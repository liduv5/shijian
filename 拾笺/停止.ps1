# Shijian - stop local server
# 2026-12-04 改：先走 HTTP 优雅停止，再兜底强杀。
#   原因：saveTimer 有 120ms 防抖，而 Stop-Process -Force 是 TerminateProcess，
#   进程被直接摘掉，SIGTERM / beforeExit 都不会触发 —— 用户点完最后一个 ✅
#   立刻关窗口时，那 120ms 内的改动会永久丢失。必须先让服务自己落盘再退。
#   端口可能因占用向上顺延（最多 12 次），所以按候选列表逐个试。

$ErrorActionPreference = 'SilentlyContinue'
$stopped = $false

for ($p = 5173; $p -le 5184; $p++) {
    try {
        $r = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/api/shutdown" -f $p) `
            -Method Post -TimeoutSec 2 -ContentType 'application/json'
        if ($r -and $r.ok) {
            Write-Host ("Requested graceful shutdown on port {0} (saved={1})." -f $p, $r.saved)
            $stopped = $true
            break
        }
    } catch {
        # 端口不通 / 不是拾笺，试下一个
    }
}

# 给服务 3 秒自己退出（它会先 persistNow 落盘再 close）
if ($stopped) {
    for ($i = 0; $i -lt 30; $i++) {
        $p2 = Get-CimInstance Win32_Process -Filter "CommandLine LIKE '%server.js%' AND Name = 'node.exe'"
        if (-not $p2) { break }
        Start-Sleep -Milliseconds 100
    }
}

# 兜底：还没退就强杀（也覆盖「服务卡死 / 完全不响应」的情况）
$procs = Get-CimInstance Win32_Process -Filter "CommandLine LIKE '%server.js%' AND Name = 'node.exe'"
if ($procs) {
    $procs | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
    Write-Host ("Force-stopped {0} Shijian process(es)." -f $procs.Count)
} elseif ($stopped) {
    Write-Host "Shijian stopped gracefully."
} else {
    Write-Host "No running Shijian local server found."
}
