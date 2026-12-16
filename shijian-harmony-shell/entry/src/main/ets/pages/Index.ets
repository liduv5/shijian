import { webview } from '@kit.ArkWeb';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { fileIo } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';

const DOMAIN: number = 0x0000;
const TAG: string = 'ShijianShell';

const SHIJIAN_URL: string =
  'https://wbapp-qlmdiie5vedhwtjpkrwebn.app.workbuddy.host/?sharecode=X4WPKTHLIN';
/* 桌面长按「随手记」快捷方式直达。from=desk 与从桌面图标进来同义：
   速记页据此认为图标已存在，不再弹安装引导。 */
const QUICK_URL: string =
  'https://wbapp-qlmdiie5vedhwtjpkrwebn.app.workbuddy.host/quick.html?sharecode=X4WPKTHLIN&from=desk';

/* 用户可见的下载目录（应用专属 Download 子目录，文件管理器可见）。 */
const DOWNLOAD_DIR: string =
  '/storage/Users/currentUser/Download/com.liduv.shijian.harmony';

/* 注入到页面：屏蔽 PWA 安装横幅 + 接管 blob 附件下载。
   blob 只在页面 JS 上下文有效，原生 WebDownloadDelegate 拿 blob: URL 必失败
   （实测 item.start code=2、runJavaScript fetch 返回 null）。所以在页面上下文
   用 FileReader 把 blob 读成 base64，交给原生 JSProxy 写入 Download 目录。 */
const INJECT_SCRIPTS: Array<ScriptItem> = [{
  script: [
    "try{localStorage.setItem('sj_pwa_installed','1')}catch(e){}",
    "(function(){",
    "  var dir=" + JSON.stringify(DOWNLOAD_DIR) + ";",
    "  var orig=HTMLAnchorElement.prototype.click;",
    "  HTMLAnchorElement.prototype.click=function(){",
    "    try{",
    "      var href=this.href||'',dl=this.download||this.getAttribute('download')||'';",
    "      if(dl && href.indexOf('blob:')===0 && window.SJShell && window.SJShell.saveBlob){",
    "        var name=dl;",
    "        fetch(href).then(function(r){return r.blob();}).then(function(b){",
    "          var fr=new FileReader();",
    "          fr.onload=function(){",
    "            var s=String(fr.result||''),i=s.indexOf(',');",
    "            window.SJShell.saveBlob(name, i>=0?s.substring(i+1):s, dir);",
    "          };",
    "          fr.readAsDataURL(b);",
    "        }).catch(function(){});",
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
  saveBlob(name: string, b64: string, dir: string): void {
    if (!b64) {
      hilog.error(DOMAIN, TAG, 'saveBlob empty: %{public}s', name);
      return;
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
    } catch (error) {
      hilog.error(DOMAIN, TAG, 'saveBlob failed: %{public}s',
        (error as BusinessError).message);
    }
  }
}

@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController();
  private bridge: ShellBridge = new ShellBridge();
  private proxyReady: boolean = false;

  @StorageLink('sjShortCutKey') @Watch('onShortCutChange') shortCutKey: string = '';
  @State pageUrl: string = SHIJIAN_URL;

  aboutToAppear(): void {
    this.pageUrl = this.shortCutKey === 'quick' ? QUICK_URL : SHIJIAN_URL;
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
                this.bridge, 'SJShell', ['saveBlob'], []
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
