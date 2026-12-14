@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
cd /d "%~dp0"

echo ============================================
echo   Pull this git repository from GitHub
echo   Generic: works in ANY git repo folder.
echo ============================================
echo.

rem ---- locate git.exe (PortableGit first, then system PATH) ----
set "GIT="
for /d %%D in ("%USERPROFILE%\.workbuddy\binaries\PortableGit\versions\*") do (
  if exist "%%~D\cmd\git.exe" set "GIT=%%~D\cmd\git.exe"
)
if not defined GIT (
  for /f "delims=" %%i in ('where git 2^>nul') do if not defined GIT set "GIT=%%i"
)
if not defined GIT (
  echo [ERROR] git.exe not found. Is WorkBuddy or Git installed?
  pause & exit /b 1
)
echo Using git: !GIT!
"!GIT!" config --global core.sshCommand "C:/Windows/System32/OpenSSH/ssh.exe"

rem ---- must be inside a git repo ----
"!GIT!" rev-parse --is-inside-work-tree >nul 2>&1
if errorlevel 1 (
  echo [ERROR] This folder is not a git repository.
  pause & exit /b 1
)

rem ---- origin: if GitHub HTTP(S), switch to SSH (this network resets HTTPS) ----
set "ORIG="
for /f "delims=" %%u in ('"!GIT!" config --get remote.origin.url 2^>nul') do set "ORIG=%%u"
if not defined ORIG (
  echo [ERROR] No 'origin' remote. Add one first, e.g.:
  echo         git remote add origin git@github.com:OWNER/REPO.git
  pause & exit /b 1
)
if "!ORIG:~0,19!"=="https://github.com/" (
  set "REST=!ORIG:~19!"
  "!GIT!" remote set-url origin "git@github.com:!REST!"
  echo [origin] HTTPS -^> SSH: git@github.com:!REST!
)
if "!ORIG:~0,18!"=="http://github.com/" (
  set "REST=!ORIG:~18!"
  "!GIT!" remote set-url origin "git@github.com:!REST!"
  echo [origin] HTTP -^> SSH: git@github.com:!REST!
)

rem ---- current branch ----
set "BR="
for /f "delims=" %%b in ('"!GIT!" rev-parse --abbrev-ref HEAD 2^>nul') do set "BR=%%b"
if not defined BR set "BR=master"
if /I "!BR!"=="HEAD" set "BR=master"
echo Branch: !BR!

echo.

rem ---- exe 已纳入 git；运行时被 Windows 锁定，pull 会覆盖失败。先提示托盘退出 ----
"!GIT!" ls-files --error-unmatch bin/shijian.exe >nul 2>&1
if not errorlevel 1 (
  tasklist /FI "IMAGENAME eq shijian.exe" 2>nul | findstr /I "shijian.exe" >nul
  if not errorlevel 1 (
    echo [NOTE] Shijian is running; bin\shijian.exe is locked. Quit it from the tray icon, then retry.
    echo.
    pause
    exit /b 1
  )
)

echo Pulling latest from GitHub (branch "!BR!"^)...
"!GIT!" pull origin !BR!
if errorlevel 1 (
  echo.
  echo [FAILED] See the error above.
  echo   - "would be overwritten by merge" = you have local edits not committed; run the Push script first.
  echo   - "Connection reset" / timeout = network blocking GitHub, use VPN/hotspot then retry.
  echo   - "Permission denied (publickey)" = SSH key not accepted for this account.
  echo   - "couldn't find remote ref" = branch name differs on remote, check "git branch -a".
) else (
  echo.
  echo [OK] Pull finished.
)
echo.
pause
endlocal