import { webview } from '@kit.ArkWeb';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const DOMAIN: number = 0x0000;
const TAG: string = 'ShijianShell';

const SHIJIAN_URL: string =
  'https://wbapp-qlmdiie5vedhwtjpkrwebn.app.workbuddy.host/?sharecode=X4WPKTHLIN';

@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController();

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
      Web({ src: SHIJIAN_URL, controller: this.controller })
        .width('100%')
        .height('100%')
        .javaScriptAccess(true)
        .domStorageAccess(true)
        .databaseAccess(true)
        .imageAccess(true)
        .zoomAccess(false)
        .backgroundColor('#F4F3EF')
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP])
        .onPageEnd((event) => {
          hilog.info(DOMAIN, TAG, 'page loaded: %{public}s', event?.url ?? '');
        })
        .onError((event) => {
          hilog.error(DOMAIN, TAG, 'page error: %{public}s', event?.description ?? '');
        })
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#F4F3EF')
  }
}
