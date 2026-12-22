import { webview } from '@kit.ArkWeb';
import { window } from '@kit.ArkUI';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { fileIo } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { connection } from '@kit.NetworkKit';
import { resourceManager } from '@kit.LocalizationKit';

const DOMAIN: number = 0x0000;
const TAG: string = 'ShijianShell';

const SHIJIAN_URL: string =
  'https://wbapp-qlmdiie5vedhwtjpkrwebn.app.workbuddy.host/?sharecode=X4WPKTHLIN';
/* 桌面长按「随手记」快捷方式直达。from=desk 与从桌面图标进来同义：
   速记页据此认为图标已存在，不再弹安装引导。 */
const QUICK_URL: string =
  'https://wbapp-qlmdiie5vedhwtjpkrwebn.app.workbuddy.host/quick.html?sharecode=X4WPKTHLIN&from=desk';

const SHIJIAN_ORIGIN: string = 'https://wbapp-qlmdiie5vedhwtjpkrwebn.app.workbuddy.host';

/* 用户可见的下载目录（应用专属 Download 子目录，文件管理器可见）。 */
const DOWNLOAD_DIR: string =
  '/storage/Users/currentUser/Download/com.liduv.shijian.harmony';

/* 本地优先：
   · 数据层本来就是本地的（local.js 写 WebView localStorage，附件进 IndexedDB），
     只有用户在同步面板手动点同步才联网。
   · 页面外壳：构建前由 sync-web.js 把 拾笺云端 的运行时资源同步进安装包
     rawfile/web。联网时每次从云端拉最新页面（CacheMode.Online，不吃旧缓存）；
     断网时由 onInterceptRequest 直接从安装包读同一份资源回给 WebView，
     页面 URL / origin 不变，localStorage、IndexedDB 里的笔记与附件照常读写。 */
const OFFLINE_MIME_MAP: Map<string, string> = new Map<string, string>();
OFFLINE_MIME_MAP.set('html', 'text/html');
OFFLINE_MIME_MAP.set('htm', 'text/html');
OFFLINE_MIME_MAP.set('js', 'application/javascript');
OFFLINE_MIME_MAP.set('mjs', 'application/javascript');
OFFLINE_MIME_MAP.set('css', 'text/css');
OFFLINE_MIME_MAP.set('json', 'application/json');
OFFLINE_MIME_MAP.set('webmanifest', 'application/manifest+json');
OFFLINE_MIME_MAP.set('png', 'image/png');
OFFLINE_MIME_MAP.set('jpg', 'image/jpeg');
OFFLINE_MIME_MAP.set('jpeg', 'image/jpeg');
OFFLINE_MIME_MAP.set('webp', 'image/webp');
OFFLINE_MIME_MAP.set('gif', 'image/gif');
OFFLINE_MIME_MAP.set('ico', 'image/x-icon');
OFFLINE_MIME_MAP.set('svg', 'image/svg+xml');
OFFLINE_MIME_MAP.set('woff', 'font/woff');
OFFLINE_MIME_MAP.set('woff2', 'font/woff2');
OFFLINE_MIME_MAP.set('ttf', 'font/ttf');
OFFLINE_MIME_MAP.set('txt', 'text/plain');

/* 同源 URL → 安装包内相对路径；非本站、带 .. 路径一律不接管。 */
function offlinePathOf(url: string): string {
  if (!url.startsWith(SHIJIAN_ORIGIN)) return '';
  let rest: string = url.substring(SHIJIAN_ORIGIN.length);
  const q: number = rest.indexOf('?');
  if (q >= 0) rest = rest.substring(0, q);
  const h: number = rest.indexOf('#');
  if (h >= 0) rest = rest.substring(0, h);
  if (rest.indexOf('..') >= 0) return '';
  if (rest === '' || rest === '/') return '/index.html';
  if (rest.endsWith('/')) return rest + 'index.html';
  return rest;
}

function offlineMimeOf(path: string): string {
  const dot: number = path.lastIndexOf('.');
  if (dot < 0) return 'application/octet-stream';
  const ext: string = path.substring(dot + 1).toLowerCase();
  const mime: string | undefined = OFFLINE_MIME_MAP.get(ext);
  return mime ? mime : 'application/octet-stream';
}

/* 当前是否没有可用网络。查询失败时按「在线」处理，宁可走网络也不误判离线。 */
function deviceOffline(): boolean {
  try {
    return !connection.hasDefaultNetSync();
  } catch (e) {
    return false;
  }
}

/* 注入到页面（文档开始前）：
   1. 屏蔽 PWA 安装横幅；
   2. 停用 Service Worker：原生壳自己负责离线（安装包 rawfile 兜底）与在线拉新，
      不让 SW 缓存再插一层，避免缓存被清/版本错位时断网打不开；
   3. 接管 blob 附件下载：blob 只在页面 JS 上下文有效，原生 WebDownloadDelegate
      拿 blob: URL 必失败（实测 item.start code=2、runJavaScript fetch 返回 null）。
      页面上下文用 FileReader 把 blob 读成 base64，交给原生 JSProxy 写入 Download 目录。 */
const INJECT_SCRIPTS: Array<ScriptItem> = [{
  script: [
    "try{localStorage.setItem('sj_pwa_installed','1')}catch(e){}",
    "(function(){try{var c=navigator.serviceWorker;if(c){var off=function(){return Promise.reject(new Error('sw off in shell'));};try{Object.defineProperty(c,'register',{value:off,configurable:true});}catch(e){try{c.register=off;}catch(e2){}}if(c.getRegistrations){c.getRegistrations().then(function(rs){rs.forEach(function(r){try{r.unregister();}catch(e){}});}).catch(function(){});}}}catch(e){}})();",
    "(function(){",
    "  var dir=" + JSON.stringify(DOWNLOAD_DIR) + ";",
    "  var orig=HTMLAnchorElement.prototype.click;",
    "  HTMLAnchorElement.prototype.click=function(){",
    "    try{",
    "      var href=this.href||'',dl=this.download||this.getAttribute('download')||'';",
    "      if(dl && href.indexOf('blob:')===0 && window.SJShell && window.SJShell.saveBlob){",
    "        var name=String(dl||'文件');",
    "        var say=function(m,ms){try{if(window.SJToast){window.SJToast(m,ms);return;}}catch(e){}try{var t=document.getElementById('toast');if(t){t.textContent=m;t.classList.add('show');clearTimeout(window.__sjShellToastT);window.__sjShellToastT=setTimeout(function(){t.classList.remove('show');},ms||2000);}}catch(e){}};",
    "        var fail=function(){say('「'+name+'」保存失败，请重试',3500);};",
    "        say('正在下载「'+name+'」…',600000);",
    "        fetch(href).then(function(r){return r.blob();}).then(function(b){",
    "          var fr=new FileReader();",
    "          fr.onprogress=function(e){if(e&&e.lengthComputable&&e.total>0){say('正在保存「'+name+'」 '+Math.min(100,Math.floor(e.loaded/e.total*100))+'%',600000);}};",
    "          fr.onload=function(){",
    "            try{",
    "              var s=String(fr.result||''),i=s.indexOf(',');",
    "              var res=window.SJShell.saveBlob(name, i>=0?s.substring(i+1):s, dir);",
    "              if(res==='fail'||res==='empty'){fail();}",
    "              else{say('「'+name+'」已保存到手机「下载」文件夹',3500);}",
    "            }catch(e){fail();}",
    "          };",
    "          fr.onerror=fail;",
    "          fr.readAsDataURL(b);",
    "        }).catch(fail);",
    "        return;",
    "      }",
    "    }catch(e){}",
    "    return orig.apply(this,arguments);",
    "  };",
    "})();"
  ].join(''),
  scriptRules: ['*'],
}];

/* 原生侧 JSProxy：页面把 blob 的 base64 交回来，解码写入 Download 目录。 */
class ShellBridge {
  /* 导图页按钮切横屏、退出导图恢复竖屏。固定方向不受旋转锁影响，符合
     「点按钮才转」的预期；页面切走时 web 侧会显式传 portrait 复位。 */
  setOrientation(mode: string): void {
    try {
      const stage = AppStorage.get<window.WindowStage>('sjWindowStage');
      if (!stage) {
        hilog.error(DOMAIN, TAG, 'setOrientation no window stage');
        return;
      }
      const win: window.Window = stage.getMainWindowSync();
      const want: window.Orientation = String(mode) === 'landscape'
        ? window.Orientation.LANDSCAPE : window.Orientation.PORTRAIT;
      win.setPreferredOrientation(want, (err: BusinessError) => {
        if (err.code) hilog.error(DOMAIN, TAG, 'setOrientation failed: %{public}s', err.message);
        else hilog.info(DOMAIN, TAG, 'setOrientation ok: %{public}s', String(mode));
      });
    } catch (error) {
      hilog.error(DOMAIN, TAG, 'setOrientation error: %{public}s',
        (error as BusinessError).message);
    }
  }

  saveBlob(name: string, b64: string, dir: string): string {
    if (!b64) {
      hilog.error(DOMAIN, TAG, 'saveBlob empty: %{public}s', name);
      return 'empty';
    }
    try {
      const helper = new util.Base64Helper();
      const bytes: Uint8Array = helper.decodeSync(b64);
      const safe: string = name.replace(/[\\/:*?"<>|]/g, '_');
      const filePath: string = dir + '/' + safe;
      try { fileIo.mkdirSync(dir, true); } catch (_) {}
      const file = fileIo.openSync(filePath,
        fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
      fileIo.writeSync(file.fd, bytes.buffer);
      fileIo.closeSync(file);
      hilog.info(DOMAIN, TAG, 'saveBlob ok: %{public}s bytes=%{public}d',
        filePath, bytes.length);
      return 'ok';
    } catch (error) {
      hilog.error(DOMAIN, TAG, 'saveBlob failed: %{public}s',
        (error as BusinessError).message);
      return 'fail';
    }
  }
}

@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController();
  private bridge: ShellBridge = new ShellBridge();
  private proxyReady: boolean = false;
  private resMgr: resourceManager.ResourceManager | null = null;

  @StorageLink('sjShortCutKey') @Watch('onShortCutChange') shortCutKey: string = '';
  @State pageUrl: string = SHIJIAN_URL;

  aboutToAppear(): void {
    try {
      this.resMgr = getContext(this).resourceManager;
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'get resourceManager failed');
    }
    this.pageUrl = this.shortCutKey === 'quick' ? QUICK_URL : SHIJIAN_URL;
    hilog.info(DOMAIN, TAG, 'offline=%{public}d', deviceOffline() ? 1 : 0);
  }

  /* 断网时把同源静态资源请求换成安装包里的离线副本；返回 null 表示不接管。 */
  private interceptOffline(url: string): WebResourceResponse | null {
    if (!deviceOffline() || !this.resMgr) return null;
    const path: string = offlinePathOf(url);
    if (!path) return null;
    /* 云端接口（同步 / 存储 / 登录）永远不接管，断网时就让它如实失败。 */
    if (path.startsWith('/.cloud/') || path.startsWith('/api/') || path.startsWith('/__sjdl/')) return null;
    try {
      const bytes: Uint8Array = this.resMgr.getRawFileContentSync('web' + path);
      const mime: string = offlineMimeOf(path);
      const resp: WebResourceResponse = new WebResourceResponse();
      resp.setResponseCode(200);
      resp.setReasonMessage('OK');
      resp.setResponseEncoding('utf-8');
      resp.setResponseMimeType(mime);
      const headers: Array<Header> = [
        { headerKey: 'Content-Type', headerValue: mime },
        { headerKey: 'Cache-Control', headerValue: 'no-store' },
      ];
      resp.setResponseHeader(headers);
      resp.setResponseData(bytes.buffer as ArrayBuffer);
      resp.setResponseIsReady(true);
      return resp;
    } catch (e) {
      return null;
    }
  }

  onShortCutChange(): void {
    const url: string = this.shortCutKey === 'quick' ? QUICK_URL : SHIJIAN_URL;
    if (url === this.pageUrl) return;
    this.pageUrl = url;
    try {
      this.controller.loadUrl(url);
    } catch (error) {
      hilog.error(DOMAIN, TAG, 'loadUrl failed: %{public}s', (error as BusinessError).message);
    }
  }

  onBackPress(): boolean | void {
    try {
      if (this.controller.accessBackward()) {
        this.controller.backward();
        return true;
      }
    } catch (error) {
      hilog.error(DOMAIN, TAG, 'backward failed: %{public}s', (error as BusinessError).message);
    }
    return false;
  }

  build() {
    Column() {
      Web({ src: this.pageUrl, controller: this.controller })
        .width('100%')
        .height('100%')
        .javaScriptAccess(true)
        .domStorageAccess(true)
        .databaseAccess(true)
        .imageAccess(true)
        .javaScriptOnDocumentStart(INJECT_SCRIPTS)
        .onInterceptRequest((event) => {
          if (!event || !event.request) return null;
          try {
            if (event.request.getRequestMethod() !== 'GET') return null;
            const url: string = event.request.getRequestUrl();
            const resp: WebResourceResponse | null = this.interceptOffline(url);
            if (resp) {
              hilog.info(DOMAIN, TAG, 'offline serve: %{public}s', url);
            }
            return resp;
          } catch (e) {
            return null;
          }
        })
        .cacheMode(CacheMode.Online)
        .zoomAccess(false)
        .horizontalScrollBarAccess(false)
        .verticalScrollBarAccess(false)
        .overScrollMode(OverScrollMode.NEVER)
        .backgroundColor('#F4F3EF')
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP])
        .onPageEnd((event) => {
          /* 注册 JSProxy 必须在 Web 组件挂载、controller 绑定后；
             aboutToAppear 里调用会报 napi unwrap webviewController failed。 */
          if (!this.proxyReady) {
            try {
              fileIo.mkdirSync(DOWNLOAD_DIR, true);
            } catch (_) {}
            try {
              this.controller.registerJavaScriptProxy(
                this.bridge, 'SJShell', ['saveBlob', 'setOrientation'], []
              );
              this.proxyReady = true;
              hilog.info(DOMAIN, TAG, 'jsproxy ready dir=%{public}s', DOWNLOAD_DIR);
              /* JSProxy 与注入脚本要在「下一次页面加载」后才在页面上下文可见，
                 注册完立刻重载一次，让 hook 能拿到 window.SJShell。仅重载一次。 */
              this.controller.loadUrl(this.pageUrl);
            } catch (error) {
              hilog.error(DOMAIN, TAG, 'register proxy failed: %{public}s',
                (error as BusinessError).message);
            }
          }
          hilog.info(DOMAIN, TAG, 'page loaded: %{public}s', event?.url ?? '');
        })
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#F4F3EF')
  }
}
