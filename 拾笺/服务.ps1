# 拾笺 · 后台启动本地服务（供「开机自动启动」使用）
# 只拉起 node 服务，不开浏览器、不开应用窗口、不留黑框。
# 手动停止：项目根目录的 停止.bat
# 手动运行：powershell -NoProfile -ExecutionPolicy Bypass -File "服务.ps1"

$ErrorActionPreference = 'SilentlyContinue'

$base = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $base

$port = 5173
if ($env:PORT -and $env:PORT -match '^\d+$') { $port = [int]$env:PORT }

# 1) 服务已在运行：直接退出，避免第二个 node 进程改同一份数据。
#    2026-12-10 两处修正：
#    a) 不能只探 $port 这一个端口。实例可能因端口被占顺延到 5174+，只查 5173 会判成
#       「没在运行」，于是白起一个后端 —— 两个进程各持一份内存数据，保存时整份写盘会
#       互相覆盖，实测丢笔记。扫描范围与 server.js 的顺延次数一致（5173..5184）。
#       这条尤其重要：本脚本是「登录时自启」，最容易和随后手动打开的实例撞在一起。
#    b) 探测目标从 /api/state 换成 /api/service-info。前者要把整库 filter 再
#       JSON.stringify（实测 42 篇就 1MB+），服务正忙（persistNow 是同步写盘）时
#       2 秒内答不出来就误判；后者只读 build.json 和几个 mtime，带 1.5s 缓存。
#    判据与 server.js 的 probeShijian 保持一致：build + dir 都在才算拾笺，
#    避免别的服务恰好占着这些端口时被误认成「已在运行」。
function Test-Shijian {
    param([int]$P)
    try {
        $r = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/api/service-info?t={1}" -f $P, [DateTime]::UtcNow.Ticks) -TimeoutSec 2
        return [bool]($r -and $r.build -is [string] -and $r.dir -is [string])
    } catch {
        return $false
    }
}

foreach ($p in (@($port) + @(5173..5184 | Where-Object { $_ -ne $port }))) {
    if (Test-Shijian -P $p) { exit 0 }
}

# 2) 找 node.exe：随包 runtime → PATH → 标准安装目录 → WorkBuddy 内置运行时
$cands = New-Object System.Collections.ArrayList
[void]$cands.Add((Join-Path $base 'runtime\win\node.exe'))
$cmd = Get-Command node.exe -ErrorAction SilentlyContinue
if ($cmd) { [void]$cands.Add($cmd.Source) }
[void]$cands.Add((Join-Path $env:ProgramFiles 'nodejs\node.exe'))
if (${env:ProgramFiles(x86)}) {
    [void]$cands.Add((Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe'))
}
[void]$cands.Add((Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe'))
$wb = Join-Path $env:USERPROFILE '.workbuddy\binaries\node\versions'
if (Test-Path -LiteralPath $wb) {
    Get-ChildItem -Path $wb -Directory |
        Sort-Object Name -Descending |
        ForEach-Object { [void]$cands.Add((Join-Path $_.FullName 'node.exe')) }
}

$node = $null
foreach ($c in $cands) {
    if ($c -and (Test-Path -LiteralPath $c)) { $node = $c; break }
}

$log = Join-Path $base '服务启动失败.log'
if (-not $node) {
    "找不到 node.exe，拾笺服务没能启动。" | Out-File -FilePath $log -Encoding utf8
    exit 1
}

# 3) 后台启动，窗口隐藏；服务自身的日志由 server.js 自行处理
Start-Process -FilePath $node -ArgumentList 'server.js' -WorkingDirectory $base -WindowStyle Hidden
exit 0
