import { webview } from '@kit.ArkWeb';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { picker, fileUri } from '@kit.CoreFileKit';

const DOMAIN: number = 0x0000;
const TAG: string = 'ShijianShell';

const SHIJIAN_URL: string =
  'https://wbapp-qlmdiie5vedhwtjpkrwebn.app.workbuddy.host/?sharecode=X4WPKTHLIN';
/* 桌面长按「随手记」快捷方式直达。from=desk 与从桌面图标进来同义：
   速记页据此认为图标已存在，不再弹安装引导。 */
const QUICK_URL: string =
  'https://wbapp-qlmdiie5vedhwtjpkrwebn.app.workbuddy.host/quick.html?sharecode=X4WPKTHLIN&from=desk';

@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController();
  private downloadDelegate: webview.WebDownloadDelegate = new webview.WebDownloadDelegate();
  /* 原生壳里不需要「添加到桌面」提示：页面脚本读 sj_pwa_installed 判断已安装。 */
  private noPwaTipScripts: Array<ScriptItem> = [{
    script: "try{localStorage.setItem('sj_pwa_installed','1')}catch(e){}",
    scriptRules: ['*'],
  }];

  @StorageLink('sjShortCutKey') @Watch('onShortCutChange') shortCutKey: string = '';
  @State pageUrl: string = SHIJIAN_URL;

  aboutToAppear(): void {
    this.pageUrl = this.shortCutKey === 'quick' ? QUICK_URL : SHIJIAN_URL;
    this.setupDownloadDelegate();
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

  /* ArkWeb 把 <a download> / Content-Disposition 附件的下载事件交给
     WebDownloadDelegate。没有委托时下载只落在应用临时目录（用户看不到），
     页面脚本却只拿到「动作已发出」的返回值，于是提示「正在下载」却找不到文件。
     onBeforeDownload 里用系统 Download 目录选择器指定落盘路径，是官方唯一
     能把文件放进用户可见下载目录的方式。 */
  private setupDownloadDelegate(): void {
    try {
      this.downloadDelegate.onBeforeDownload((item: webview.WebDownloadItem) => {
        const suggested: string = item.getSuggestedFileName() || '拾笺附件';
        try {
          const options = new picker.DocumentSaveOptions();
          options.pickerMode = picker.DocumentPickerMode.DOWNLOAD;
          options.newFileNames = [suggested];
          const context = this.getUIContext().getHostContext();
          if (!context) {
            item.cancel();
            return;
          }
          const viewPicker = new picker.DocumentViewPicker(context);
          viewPicker.save(options).then((uris: Array<string>) => {
            if (!uris || uris.length === 0 || !uris[0]) {
              item.cancel();
              return;
            }
            try {
              item.start(new fileUri.FileUri(uris[0]).path);
              hilog.info(DOMAIN, TAG, 'download started: %{public}s', suggested);
            } catch (error) {
              hilog.error(DOMAIN, TAG, 'download start failed: %{public}s',
                (error as BusinessError).message);
              item.cancel();
            }
          }).catch((error: BusinessError) => {
            hilog.error(DOMAIN, TAG, 'download picker failed: %{public}s', error.message);
            item.cancel();
          });
        } catch (error) {
          hilog.error(DOMAIN, TAG, 'download prepare failed: %{public}s',
            (error as BusinessError).message);
          item.cancel();
        }
      });
      this.downloadDelegate.onDownloadUpdated((item: webview.WebDownloadItem) => {
        hilog.info(DOMAIN, TAG, 'download progress: %{public}s %{public}d%%',
          item.getGuid(), Math.round(item.getPercentComplete()));
      });
      this.downloadDelegate.onDownloadFailed((item: webview.WebDownloadItem) => {
        hilog.error(DOMAIN, TAG, 'download failed: %{public}s code=%{public}d',
          item.getGuid(), item.getLastErrorCode());
      });
      this.downloadDelegate.onDownloadFinish((item: webview.WebDownloadItem) => {
        hilog.info(DOMAIN, TAG, 'download finish: %{public}s', item.getGuid());
      });
      this.controller.setDownloadDelegate(this.downloadDelegate);
    } catch (error) {
      hilog.error(DOMAIN, TAG, 'setDownloadDelegate failed: %{public}s',
        (error as BusinessError).message);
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
        .javaScriptOnDocumentStart(this.noPwaTipScripts)
        .zoomAccess(false)
        .horizontalScrollBarAccess(false)
        .verticalScrollBarAccess(false)
        .overScrollMode(OverScrollMode.NEVER)
        .backgroundColor('#F4F3EF')
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP])
        .onPageEnd((event) => {
          hilog.info(DOMAIN, TAG, 'page loaded: %{public}s', event?.url ?? '');
        })
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#F4F3EF')
  }
}
