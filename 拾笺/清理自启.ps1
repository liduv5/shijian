# 拾笺 · 清理残留的开机自启
# ------------------------------------------------------------
# 2026-12-12 起拾笺不提供任何开机自启：用户要求「不用拾笺时，系统里不留
# 任何拾笺相关进程 / 脚本 / 服务」。登录后既不跑 node 服务，也不驻留托盘。
#
# 本脚本只做一件事：把历史版本可能装过的自启项清干净。
#   · 计划任务「拾笺服务」
#   · HKCU\Software\Microsoft\Windows\CurrentVersion\Run 下的「拾笺服务」
#   · 启动文件夹里的 拾笺服务.lnk / 留白服务.lnk（含改名后的 .bak）
#
# 用法：
#   powershell -NoProfile -ExecutionPolicy Bypass -File 清理自启.ps1
# 旧文档里的 -Uninstall 参数仍可传，行为相同。

param([switch]$Uninstall)

$ErrorActionPreference = 'SilentlyContinue'
$taskName = '拾笺服务'
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$startupDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
$removed = @()

# 1) 计划任务
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    $removed += '计划任务「拾笺服务」'
}

# 2) 注册表 Run 项
$props = (Get-ItemProperty -Path $runKey -ErrorAction SilentlyContinue).PSObject.Properties.Name
if ($props -contains $taskName) {
    Remove-ItemProperty -Path $runKey -Name $taskName
    $removed += '注册表 Run 项「拾笺服务」'
}

# 3) 启动文件夹快捷方式
Get-ChildItem -LiteralPath $startupDir -File -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -like '*拾笺服务*' -or $_.Name -like '*留白服务*' } |
    ForEach-Object {
        Remove-Item -LiteralPath $_.FullName -Force
        $removed += ('启动文件夹 {0}' -f $_.Name)
    }

if ($removed.Count -eq 0) {
    Write-Output '没有发现拾笺的开机自启项（已确认干净）。'
} else {
    Write-Output ('已移除 {0} 处自启：' -f $removed.Count)
    $removed | ForEach-Object { Write-Output ('  · ' + $_) }
}
Write-Output '拾笺完全手动启动：双击桌面图标或 启动.vbs；关闭窗口即结束本地服务。'
