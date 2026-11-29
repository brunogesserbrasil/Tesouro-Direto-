<#
.SYNOPSIS
  Cria (ou remove) a tarefa do Agendador do Windows que roda a atualização local.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\instalar_tarefa.ps1              # seg a sex, 20h30
  powershell -ExecutionPolicy Bypass -File scripts\instalar_tarefa.ps1 -Hora 19:00  # outro horário
  powershell -ExecutionPolicy Bypass -File scripts\instalar_tarefa.ps1 -Remover     # desinstala
#>
param(
  [string]$Hora = '20:30',
  [switch]$Remover
)

$Nome = 'Tesouro Direto Analytics - atualizar dados'
$Repo = Split-Path -Parent $PSScriptRoot
$Script = Join-Path $PSScriptRoot 'atualizar_local.ps1'

if ($Remover) {
  Unregister-ScheduledTask -TaskName $Nome -Confirm:$false
  Write-Host "Tarefa '$Nome' removida."
  return
}

$acao = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Script`"" `
  -WorkingDirectory $Repo
$gatilho = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday, Tuesday, Wednesday, Thursday, Friday -At $Hora
# StartWhenAvailable: se o PC estiver desligado no horário, roda assim que for ligado.
# Limite de 4 h para acomodar o botão "Lembrar mais tarde".
$config = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Hours 4) -MultipleInstances IgnoreNew
# Só com o usuário logado: a janela de confirmação e o login do GitHub precisam da sessão.
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $Nome -Action $acao -Trigger $gatilho -Settings $config -Principal $principal `
  -Description 'Baixa o CSV do Tesouro Direto e o VNA/ETTJ da ANBIMA e envia ao GitHub (Tesouro Direto Analytics).' `
  -Force | Out-Null

$t = Get-ScheduledTask -TaskName $Nome
$info = $t | Get-ScheduledTaskInfo
Write-Host "Tarefa '$Nome' instalada: seg a sex às $Hora. Próxima execução: $($info.NextRunTime)"
