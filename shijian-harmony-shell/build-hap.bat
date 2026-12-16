@echo off
setlocal
cd /d "%~dp0"
set "NODE_HOME=D:\Program Files\DevEco Studio\tools\node"
set "JAVA_HOME=D:\Program Files\DevEco Studio\jbr"
set "DEVECO_SDK_HOME=D:\Program Files\DevEco Studio\sdk"
set "OHOS_BASE_SDK_HOME=%DEVECO_SDK_HOME%"
set "PATH=%NODE_HOME%;%JAVA_HOME%\bin;%PATH%"
"%NODE_HOME%\node.exe" "%~dp0sync-web.js"
if errorlevel 1 exit /b 1
call "D:\Program Files\DevEco Studio\tools\hvigor\bin\hvigorw.bat" --no-daemon assembleHap --mode module -p product=default -p buildMode=debug
endlocal
