/**
 * 拾笺 · 桌面版入口（Electron）
 * 启动本地服务 → 打开独立窗口。数据存放在系统用户目录，卸载/升级不丢。
 */
const { app, BrowserWindow, Menu, shell, dialog, ipcMain } = require('electron');
const path = require('path');
const net = require('net');
const fsp = require('fs').promises;
const MIG = require('./migrate.js');

/* 启动耗时诊断：只有设了 SJ_TRACE=1 才输出，正常双击启动零日志。
   用 process.uptime() 而不是 Date.now()——后者会被系统校时带偏，
   而这里关心的是「从进程起来到现在过了多久」。
   用途：分清「Electron 框架本身慢」和「我们的服务端/页面慢」，
   否则优化只能靠猜。 */
const TRACE_ON = !!process.env.SJ_TRACE;
const TRACE_FILE = process.env.SJ_TRACE_FILE || '';
const upMs = () => Math.round(process.uptime() * 1000);
const trace = (label) => {
  if (!TRACE_ON) return;
  const line = `[trace] ${label} +${upMs()}ms`;
  console.log(line);
  /* Windows 的 GUI 子系统进程 stdout 不可靠（从资源管理器启动时根本没有
     控制台），所以再写一份到文件。测启动耗时时靠这个文件取数。 */
  if (TRACE_FILE) { try { require('fs').appendFileSync(TRACE_FILE, line + '\n'); } catch (_) {} }
};
trace('main.js 载入');

// 数据目录放到用户目录（macOS: ~/Library/Application Support/拾笺/data）
process.env.SHIJIAN_DATA_DIR = process.env.SHIJIAN_DATA_DIR
  || path.join(app.getPath('userData'), 'data');

const PORT = Number(process.env.PORT || 5173);
let mainWindow = null;
let serverHandle = null;

function waitForPort(port, timeout = 10000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => { socket.destroy(); resolve(); });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() - started > timeout) reject(new Error('本地服务启动超时'));
        else setTimeout(tick, 120);
      });
    };
    tick();
  });
}

async function createWindow() {
  trace('createWindow 开始');
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 900,
    minHeight: 560,
    title: '拾笺',
    backgroundColor: '#f4f3ef',
    autoHideMenuBar: true,
    webPreferences: {
      /* 只为一件事开 preload：导出时弹系统「另存为」。
         Electron 没有 showSaveFilePicker，网页里那套选位置的办法用不了，
         不给这条通道的话导出只能静默落到下载目录（用户 2026-11-22 反馈）。 */
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost')) {
      return { action: 'allow' };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  const realPort = serverHandle.address().port;
  await waitForPort(realPort);
  trace('端口就绪');
  /* 首屏可交互(非 load)通常早于 did-finish-load，两个都记，
     差值就是「脚本跑完到最后一个资源到位」的尾巴。 */
  mainWindow.webContents.once('did-finish-load', () => trace('页面 load 完成'));
  await mainWindow.loadURL(`http://127.0.0.1:${realPort}`);
  mainWindow.on('closed', () => { mainWindow = null; });
}

/* 导出备份：弹系统保存框，写到用户选的位置。
   defaultPath 指到下载目录 + 建议文件名，用户只改目录就行。 */
ipcMain.handle('sj:save-file', async (event, payload) => {
  const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
  const name = String((payload && payload.defaultName) || '拾笺导出.bin');
  const res = await dialog.showSaveDialog(win, {
    title: '选择保存位置',
    defaultPath: path.join(app.getPath('downloads'), name),
    buttonLabel: '保存',
  });
  if (res.canceled || !res.filePath) return 'canceled';
  try {
    await fsp.writeFile(res.filePath, Buffer.from(payload.bytes));
    return 'saved';
  } catch (e) {
    return 'error:' + (e && e.message ? e.message : e);
  }
});

function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        {
          label: '退出',
          accelerator: process.platform === 'darwin' ? 'Cmd+Q' : 'Alt+F4',
          click: () => app.quit(),
        },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新载入' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '数据目录',
          click: () => {
            dialog.showMessageBox({
              type: 'info',
              title: '数据目录',
              message: '所有笔记与附件保存在：',
              detail: process.env.SHIJIAN_DATA_DIR,
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* 首次启动时把老「解压即用」版的数据接过来。
   必须在 require('../server.js') 之前跑完：server.js 在 require 那一刻
   就把 DATA_DIR 定死了，之后再改环境变量不会生效。

   只在新位置还没有库时才问，已有库一律静默放行——否则用户第二次启动
   又被弹一次对话框，会以为程序坏了。 */
async function ensureLibrary() {
  const dataDir = process.env.SHIJIAN_DATA_DIR;
  if (MIG.hasLibrary(dataDir)) return;

  const moveIn = async (src) => {
    const n = MIG.countNotes(src);
    const r = await dialog.showMessageBox({
      type: 'question',
      buttons: ['迁移过来', '不迁移，用空白库', '选择其他位置…'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
      message: `检测到已有的笔记库（${n} 篇）`,
      detail: `位置：${src}\n\n`
        + '迁移会把笔记复制到新位置，原文件夹保持不动，随时可以回退。',
    });
    if (r.response === 1) return;
    if (r.response === 2) {
      const pick = await dialog.showOpenDialog({
        title: '选择旧版拾笺的 data 文件夹',
        properties: ['openDirectory'],
        message: '选中那个含 db.json 的 data 文件夹',
      });
      if (pick.canceled || !pick.filePaths[0]) return;
      const alt = pick.filePaths[0];
      if (!MIG.hasLibrary(alt)) {
        await dialog.showMessageBox({ type: 'warning', message: '这个文件夹里没有 db.json', detail: alt });
        return;
      }
      return moveIn(alt);
    }
    const res = MIG.migrate(src, dataDir);
    if (res.ok) {
      trace(`已迁移旧库（${n} 篇）`);
      return;
    }
    await dialog.showMessageBox({
      type: 'error',
      message: '迁移没有完成',
      detail: (res.error || '未知原因') + '\n\n程序会用空白库启动，原来的笔记没有受影响。',
    });
  };

  const found = MIG.pickLegacy(MIG.legacyCandidates({
    exeDir: path.dirname(app.getPath('exe')),
    appData: app.getPath('appData'),
    home: app.getPath('home'),
  }));
  if (found) { await moveIn(found); return; }

  /* 一个候选都没命中：问要不要手动指路。
     故意默认选「空白库」——用户第一次装、本来就没有旧数据时，
     不该被一个必选对话框挡住。 */
  const r = await dialog.showMessageBox({
    type: 'question',
    buttons: ['选择旧的 data 文件夹…', '直接用空白库'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    message: '这是第一次启动',
    detail: '如果之前用的是解压版拾笺，可以选中它里面的 data 文件夹，笔记会复制过来（原文件夹不动）。\n\n'
      + `新数据将保存在：\n${dataDir}`,
  });
  if (r.response !== 0) return;
  const pick = await dialog.showOpenDialog({
    title: '选择旧版拾笺的 data 文件夹',
    properties: ['openDirectory'],
    message: '选中那个含 db.json 的 data 文件夹',
  });
  if (pick.canceled || !pick.filePaths[0]) return;
  const alt = pick.filePaths[0];
  if (!MIG.hasLibrary(alt)) {
    await dialog.showMessageBox({ type: 'warning', message: '这个文件夹里没有 db.json', detail: alt });
    return;
  }
  return moveIn(alt);
}

app.whenReady().then(async () => {
  trace('app ready（Electron 框架就绪）');
  try {
    await ensureLibrary();
    trace('数据目录就绪');
    const mod = require('../server.js');
    trace('server.js 载入完成');
    serverHandle = await mod.start(PORT, '127.0.0.1');
    trace('服务端 listen 完成');
    buildMenu();
    trace('菜单构建完成');
    await createWindow();
  } catch (e) {
    dialog.showErrorBox('启动失败', e.message);
    app.quit();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (serverHandle && serverHandle.close) {
    try { serverHandle.close(); } catch (e) { /* ignore */ }
  }
});
