@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
cd /d "%~dp0"

echo ============================================
echo   Push this git repository to GitHub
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
set "MSG="
set /p MSG=Commit message (press Enter to use default): 
if not defined MSG set "MSG=update %DATE% %TIME%"

echo.
echo [1/3] staging all changes...
"!GIT!" add -A
echo [2/3] committing...
"!GIT!" commit -m "!MSG!"
if errorlevel 1 echo       (nothing new to commit - will still try to push)
echo [3/3] pushing branch "!BR!" to GitHub...
"!GIT!" push origin !BR!
if errorlevel 1 (
  echo.
  echo [FAILED] See the error above.
  echo   - "Connection reset" / timeout = network blocking GitHub, use VPN/hotspot then retry.
  echo   - "Permission denied (publickey)" = SSH key not accepted for this account.
  echo   - "src refspec ... does not match" = branch name differs, check "git branch".
) else (
  echo.
  echo [OK] Pushed successfully!
)
echo.
pause
endlocal