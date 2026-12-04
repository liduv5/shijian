# 修复 electron-builder 在 Windows 上解压 winCodeSign 失败的问题
#
# 症状：npm run dist 报
#   cannot execute ... winCodeSign ... Cannot create symbolic link :
#   A required privilege is not held by the client
# 随后 exe 用的是 Electron 默认图标（因为 rcedit 用不了）。
#
# 根因：winCodeSign 压缩包里 darwin/ 目录带 macOS 的 dylib 符号链接。
#   Windows 普通用户没有 SeCreateSymbolicLinkPrivilege，7z 解压到一半失败，
#   app-builder 就不会把临时目录改名成它认的 winCodeSign-2.6.0，
#   于是每次构建都重新解压、每次都失败。
#   Windows 打包其实只用得到 rcedit-x64.exe 和 windows-10/，darwin 丢了无所谓。
#
# 本脚本做的事：把已经解压出来的内容（或从 .7z 手动解压）放到
#   %LOCALAPPDATA%\electron-builder\Cache\winCodeSign\winCodeSign-2.6.0
# 这样 electron-builder 认为缓存已就绪，直接跳过下载解压。
#
# 用法（在 拾笺 目录下）：
#   powershell -ExecutionPolicy Bypass -File scripts\fix-wincodesign.ps1
# 建议先跑一次 npm run dist（会失败，但会把 .7z 下到缓存里），再跑本脚本。

$ErrorActionPreference = 'Stop'

$name    = 'winCodeSign'
$version = '2.6.0'
$cache   = Join-Path $env:LOCALAPPDATA "electron-builder\Cache\$name"
$target  = Join-Path $cache "$name-$version"

if (Test-Path (Join-Path $target 'rcedit-x64.exe')) {
    Write-Host "[OK] 缓存已就绪：$target" -ForegroundColor Green
    exit 0
}

if (-not (Test-Path $cache)) {
    Write-Host "[!] 缓存目录不存在：$cache" -ForegroundColor Yellow
    Write-Host "    先在本目录跑一次 npm run dist（会失败，但会下载 .7z），再运行本脚本。"
    exit 1
}

# 1) 优先复用已经解压出来、只是没改名的临时目录
$ready = Get-ChildItem $cache -Directory |
    Where-Object { $_.Name -match '^\d+$' -and (Test-Path (Join-Path $_.FullName 'rcedit-x64.exe')) } |
    Sort-Object Name |
    Select-Object -First 1

if ($ready) {
    Rename-Item -LiteralPath $ready.FullName -NewName "$name-$version" -Force
    Write-Host "[OK] 已把 $($ready.Name) 改名为 $name-$version" -ForegroundColor Green
    exit 0
}

# 2) 没有残留目录，就自己从 .7z 解压（排除 darwin，避开符号链接）
$sevenZ = Get-ChildItem $cache -Filter '*.7z' -File -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1

if (-not $sevenZ) {
    Write-Host "[!] 缓存里没有 $name 的 .7z" -ForegroundColor Yellow
    Write-Host "    先跑一次 npm run dist 让它下载，再运行本脚本。"
    exit 1
}

$sevenZip = Join-Path $PSScriptRoot '..\node_modules\7zip-bin\win\x64\7za.exe'
if (-not (Test-Path $sevenZip)) {
    $sevenZip = Join-Path $PSScriptRoot '..\node_modules\7zip-bin\win\ia32\7za.exe'
}
if (-not (Test-Path $sevenZip)) {
    Write-Host "[!] 找不到 7za.exe，先 npm install" -ForegroundColor Yellow
    exit 1
}

$tmp = Join-Path $cache '_manual'
if (Test-Path $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force -Confirm:$false }
New-Item -ItemType Directory -Path $tmp -Force | Out-Null

Write-Host "解压 $($sevenZ.Name) ..."
# -xr!darwin：排除带符号链接的 macOS 目录，Windows 打包用不到
& $sevenZip x $sevenZ.FullName "-o$tmp" -xr'!darwin' -y | Out-Null

if (-not (Test-Path (Join-Path $tmp 'rcedit-x64.exe'))) {
    Write-Host "[X] 解压结果不完整，没找到 rcedit-x64.exe" -ForegroundColor Red
    exit 1
}

Rename-Item -LiteralPath $tmp -NewName "$name-$version" -Force
Write-Host "[OK] 已生成 $target" -ForegroundColor Green
