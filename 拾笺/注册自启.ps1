# 拾笺 · 注册 / 移除「开机自启」
# ------------------------------------------------------------
# 为什么用计划任务，而不是启动文件夹 + VBScript：
#   1) Win11 26H2 起 VBScript 进入弃用期（事件日志会记
#      VBScriptDeprecationAlert），wscript 这条自启路早晚失效；
#   2) 计划任务由系统自己拉起进程，勾「隐藏」后不弹窗口，也不受
#      「默认终端是 Windows Terminal」影响（-WindowStyle Hidden 会失效）；
#   3) 注册表 Run 项指向 .vbs 时要靠文件关联，关联一旦被改就起不来。
#
# 用法：
#   注册：powershell -NoProfile -ExecutionPolicy Bypass -File 注册自启.ps1
#   撤销：powershell -NoProfile -ExecutionPolicy Bypass -File 注册自启.ps1 -Uninstall
# 任务名：拾笺服务（任务计划程序里可见，右键可禁用/删除）

param([switch]$Uninstall)

$ErrorActionPreference = 'Stop'
$base = Split-Path -Parent $MyInvocation.MyCommand.Path
$svc = Join-Path $base '服务.ps1'
$taskName = '拾笺服务'
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$startupDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'

function Clear-OldEntries {
    Remove-ItemProperty -Path $runKey -Name $taskName -ErrorAction SilentlyContinue
    Get-ChildItem -LiteralPath $startupDir -Filter '拾笺服务*.lnk' -ErrorAction SilentlyContinue |
        Remove-Item -Force -ErrorAction SilentlyContinue
}

if ($Uninstall) {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
    Clear-OldEntries
    Write-Output '已移除开机自启（计划任务 + 旧的注册表项 / 启动文件夹快捷方式）。'
    exit 0
}

if (-not (Test-Path -LiteralPath $svc)) {
    Write-Output '找不到 服务.ps1，未注册。'
    exit 1
}

$psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$action = New-ScheduledTaskAction -Execute $psExe -Argument ('-NoProfile -ExecutionPolicy Bypass -File "{0}"' -f $svc)
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -Hidden
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
    -Settings $settings -Principal $principal -Force `
    -Description '登录后在后台启动拾笺本地服务（不弹窗口）' | Out-Null

# 同一台机器上只保留一处自启，避免登录时起两份
Clear-OldEntries

Write-Output '已注册开机自启：计划任务「拾笺服务」→ 服务.ps1（登录时隐藏运行）'
