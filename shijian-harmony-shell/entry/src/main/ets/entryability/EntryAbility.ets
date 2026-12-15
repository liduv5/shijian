import { AbilityConstant, UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const DOMAIN: number = 0x0000;
const TAG: string = 'ShijianShell';

export default class EntryAbility extends UIAbility {
  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(DOMAIN, TAG, 'EntryAbility onCreate');
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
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
