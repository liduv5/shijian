# Shijian - stop local server
# 2026-12-10 改三处误伤 / 漏停：
#
#   1) 原来命中第一个能响应的端口就 break，第二个实例没人优雅停；脚本等 3 秒后
#      落到兜底 Stop-Process -Force 把它硬杀 —— 正好绕过本文件旧注释自己声明要防的事：
#      saveTimer 有 120ms 防抖，TerminateProcess 不触发 SIGTERM/beforeExit，
#      那 120ms 内的改动永久丢。现在遍历全部候选端口，逐个优雅停。
#
#   2) 原来强杀用 CommandLine LIKE '%server.js%'。秒传（FileTransfer）的入口文件
#      也叫 server.js，于是双击拾笺的「停止」会把秒传一起硬杀。现在只处理两类能
#      自证身份的进程：data\server-<port>.pid 记录的 PID，以及命令行里带拾笺绝对
#      路径的 node 进程。身份不明的 server.js 一律不动，只报告。
#
#   3) 原来对 5173..5184 盲 POST /api/shutdown。现在先 GET /api/service-info
#      验明是拾笺才 POST，避免把写操作打到恰好占着这些端口的别的程序上。
#      （拾笺的 service-info 很轻：只读 build.json + 几个 mtime，带 1.5s 缓存。）

$ErrorActionPreference = 'SilentlyContinue'
$root    = $PSScriptRoot
$dataDir = Join-Path $root 'data'

# ---------- 1. 读 pid 文件（server.js 每个端口各写一份） ----------
$records = @()
if (Test-Path -LiteralPath $dataDir) {
    Get-ChildItem -LiteralPath $dataDir -Filter 'server-*.pid' | ForEach-Object {
        try {
            $j = Get-Content -LiteralPath $_.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($j -and $j.pid) {
                $records += [pscustomobject]@{
                    File = $_.FullName
                    Pid  = [int]$j.pid
                    Port = [int]$j.port
                    Dir  = [string]$j.dir
                }
            }
        } catch { }
    }
}

# ---------- 2. 找出「确实是拾笺」的端口：验指纹，不盲 POST ----------
$ports = New-Object System.Collections.Generic.List[int]
foreach ($p in ($records | ForEach-Object { $_.Port } | Where-Object { $_ -gt 0 } | Sort-Object -Unique)) {
    if (-not $ports.Contains($p)) { $ports.Add($p) }
}
foreach ($p in (5173..5184)) { if (-not $ports.Contains($p)) { $ports.Add($p) } }

$shijianPorts = @()
foreach ($p in $ports) {
    try {
        $info = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/api/service-info?t={1}" -f $p, [DateTime]::UtcNow.Ticks) `
                 -Method Get -TimeoutSec 2
        # 拾笺指纹：build + dir 都是字符串。秒传没有这个接口，自然对不上。
        if ($info -and $info.build -is [string] -and $info.dir -is [string]) {
            $shijianPorts += [pscustomobject]@{ Port = $p; Dir = [string]$info.dir; Build = [string]$info.build }
        }
    } catch { }
}

if (-not $shijianPorts -and -not $records) {
    Write-Host "No running Shijian local server found."
    exit 0
}

# ---------- 3. 优雅停止：遍历全部拾笺端口，绝不 break ----------
$asked = @()
foreach ($sp in $shijianPorts) {
    try {
        $r = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/api/shutdown" -f $sp.Port) `
                 -Method Post -TimeoutSec 3 -ContentType 'application/json'
        if ($r -and $r.ok) {
            Write-Host ("port {0}: graceful shutdown requested (saved={1})." -f $sp.Port, $r.saved)
            $asked += $sp.Port
        }
    } catch {
        Write-Host ("port {0}: 不响应 /api/shutdown，稍后按 PID 兜底。" -f $sp.Port)
    }
}

# 给每个实例 3 秒自己落盘再退（persistNow 在退出前跑）
$deadline = (Get-Date).AddSeconds(3)
while ((Get-Date) -lt $deadline) {
    $stillUp = 0
    foreach ($sp in $shijianPorts) {
        $c = New-Object System.Net.Sockets.TcpClient
        try { $c.Connect('127.0.0.1', $sp.Port); $stillUp++ } catch { } finally { $c.Close() }
    }
    if ($stillUp -eq 0) { break }
    Start-Sleep -Milliseconds 200
}

# ---------- 4. 兜底强杀：只杀能自证身份的进程 ----------
$targets = New-Object System.Collections.Generic.HashSet[int]

# 4a. pid 文件里记的、且还活着的 node 进程
foreach ($rec in $records) {
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$($rec.Pid)"
    if ($proc -and $proc.Name -eq 'node.exe') { [void]$targets.Add($rec.Pid) }
}

# 4b. 命令行里带拾笺绝对路径的 node 进程（覆盖 pid 文件丢失/写失败的情况）
#     在 PowerShell 侧比较，不写进 WQL —— 路径含中文，WQL 转义不可靠。
$allNode = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'")
foreach ($n in $allNode) {
    $cl = [string]$n.CommandLine
    if ($cl -and $cl.IndexOf($root, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
        [void]$targets.Add([int]$n.ProcessId)
    }
}

$forceKilled = 0
foreach ($pidToKill in $targets) {
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$pidToKill"
    if (-not $proc -or $proc.Name -ne 'node.exe') { continue }
    Stop-Process -Id $pidToKill -Force
    $forceKilled++
    Write-Host ("Force-stopped PID {0}." -f $pidToKill)
}

# ---------- 5. 身份不明的 server.js：报告，不动手 ----------
$suspicious = @()
foreach ($n in @(Get-CimInstance Win32_Process -Filter "Name='node.exe'")) {
    $cl = [string]$n.CommandLine
    if (-not $cl) { continue }
    if ($cl -notmatch 'server\.js') { continue }
    if ($targets.Contains([int]$n.ProcessId)) { continue }
    # 带别的项目路径的，明确跳过（秒传等）
    $suspicious += [pscustomobject]@{ Pid = $n.ProcessId; Cmd = $cl }
}
if ($suspicious) {
    Write-Host ""
    Write-Host "以下 node 进程的命令行里也有 server.js，但无法确认是拾笺，已跳过未处理："
    foreach ($s in $suspicious) { Write-Host ("  PID {0}  {1}" -f $s.Pid, $s.Cmd) }
    Write-Host "（如果那确实是第二个拾笺实例，请用它的窗口关闭，或先确认后再手动停止。）"
}

# ---------- 6. 清掉已经失效的 pid 文件 ----------
foreach ($rec in $records) {
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$($rec.Pid)"
    if (-not $proc) {
        Remove-Item -LiteralPath $rec.File -Force
        Write-Host ("Removed stale pid file: {0}" -f (Split-Path $rec.File -Leaf))
    }
}

Write-Host ""
if ($forceKilled -gt 0) {
    Write-Host ("Shijian stopped ({0} graceful on ports: {1}; {2} force-stopped)." -f `
        $asked.Count, (($asked | Sort-Object -Unique) -join ','), $forceKilled)
} elseif ($asked.Count -gt 0) {
    Write-Host ("Shijian stopped gracefully (ports: {0})." -f (($asked | Sort-Object -Unique) -join ','))
} else {
    Write-Host "No Shijian service responded to graceful shutdown."
}
