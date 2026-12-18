import { AbilityConstant, UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const DOMAIN: number = 0x0000;
const TAG: string = 'ShijianShell';

export default class EntryAbility extends UIAbility {
  /* 桌面长按「随手记」快捷方式带 parameters.shortCutKey='quick'。
     AppStorage 是冷启动和热启动（onNewWant）两条路共用的桥；Index 页据此决定
     Web 加载主程序还是速记页。普通启动必须清空，避免上次快捷入口的残留。 */
  private applyWant(want: Want): void {
    const params = want.parameters as Record<string, Object> | undefined;
    const key = params && params['shortCutKey'];
    AppStorage.setOrCreate('sjShortCutKey', key === 'quick' ? 'quick' : '');
  }

  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(DOMAIN, TAG, 'EntryAbility onCreate');
    this.applyWant(want);
  }

  onNewWant(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(DOMAIN, TAG, 'EntryAbility onNewWant');
    this.applyWant(want);
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    /* 导图页旋转按钮经 JSProxy 调 setPreferredOrientation，桥接侧从这里取窗口。 */
    AppStorage.setOrCreate('sjWindowStage', windowStage);
    windowStage.loadContent('pages/Index', (err) => {
      if (err.code) {
        hilog.error(DOMAIN, TAG, 'loadContent failed: %{public}s', JSON.stringify(err));
        return;
      }

      const win: window.Window = windowStage.getMainWindowSync();
      win.setWindowLayoutFullScreen(true)
        .then(() => {
          win.setWindowSystemBarEnable([])
            .then(() => {
              hilog.info(DOMAIN, TAG, 'immersive fullscreen enabled');
            })
            .catch((error: BusinessError) => {
              hilog.error(DOMAIN, TAG, 'setWindowSystemBarEnable failed: %{public}s', error.message);
            });
        })
        .catch((error: BusinessError) => {
          hilog.error(DOMAIN, TAG, 'setWindowLayoutFullScreen failed: %{public}s', error.message);
        });
    });
  }

  onForeground(): void {}

  onBackground(): void {}

  onWindowStageDestroy(): void {}

  onDestroy(): void {
    hilog.info(DOMAIN, TAG, 'EntryAbility onDestroy');
  }
}
