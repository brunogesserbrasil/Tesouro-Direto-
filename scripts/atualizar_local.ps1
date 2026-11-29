<#
.SYNOPSIS
  Atualização local dos dados do Tesouro Direto Analytics.

.DESCRIPTION
  O servidor do Tesouro Transparente recusa conexões vindas de fora do Brasil
  (como os servidores do GitHub Actions). Este script roda no seu computador:

    1. pergunta se você quer atualizar agora (janela com contagem regressiva;
       sem resposta, atualiza sozinho);
    2. baixa o CSV do Tesouro Direto e o VNA/ETTJ da ANBIMA;
    3. faz commit e push para o GitHub, que recalcula, testa e republica o site.

  É chamado pela tarefa "Tesouro Direto Analytics - atualizar dados" do
  Agendador de Tarefas (instale com scripts\instalar_tarefa.ps1), mas também
  pode ser rodado à mão.

.PARAMETER SemPerguntar
  Não mostra a janela de confirmação.

.PARAMETER Simular
  Baixa os dados mas não faz commit nem push (para testar).

.PARAMETER SegundosResposta
  Tempo da contagem regressiva antes de atualizar sozinho (padrão: 120).
#>
param(
  [switch]$SemPerguntar,
  [switch]$Simular,
  [int]$SegundosResposta = 120,
  [int]$MinutosAdiar = 60
)

$ErrorActionPreference = 'Continue'
$Repo = Split-Path -Parent $PSScriptRoot
$Titulo = 'Tesouro Direto Analytics'
$PastaLog = Join-Path $Repo 'build'
New-Item -ItemType Directory -Force -Path $PastaLog | Out-Null
$Log = Join-Path $PastaLog 'atualizacao_local.log'
$env:PYTHONUTF8 = '1'
$env:PYTHONIOENCODING = 'utf-8'

function Write-Log([string]$msg) {
  $linha = '{0:yyyy-MM-dd HH:mm:ss}  {1}' -f (Get-Date), $msg
  Add-Content -Path $Log -Value $linha -Encoding UTF8
  Write-Host $linha
}

# Executa um programa externo, registra a saída no log e devolve as linhas.
function Invoke-Passo([string]$descricao, [string]$exe, [string[]]$argumentos) {
  Write-Log "> $descricao"
  $saida = & $exe @argumentos 2>&1 | ForEach-Object { "$_" }
  foreach ($l in $saida) { Add-Content -Path $Log -Value "    $l" -Encoding UTF8 }
  if ($LASTEXITCODE -ne 0) { throw "$descricao falhou (código $LASTEXITCODE). Veja o log: $Log" }
  return $saida
}

# Janela com botões e contagem regressiva. Devolve o índice do botão clicado,
# ou $Padrao se o tempo acabar.
function Show-Dialogo([string]$texto, [string[]]$botoes, [int]$padrao, [int]$segundos) {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  $form = New-Object System.Windows.Forms.Form
  $form.Text = $Titulo
  $form.StartPosition = 'CenterScreen'
  $form.TopMost = $true
  $form.FormBorderStyle = 'FixedDialog'
  $form.MaximizeBox = $false
  $form.MinimizeBox = $false
  $form.Font = New-Object System.Drawing.Font('Segoe UI', 10)
  $form.ClientSize = New-Object System.Drawing.Size(500, 210)

  $lbl = New-Object System.Windows.Forms.Label
  $lbl.Text = $texto
  $lbl.Location = New-Object System.Drawing.Point(16, 14)
  $lbl.Size = New-Object System.Drawing.Size(468, 110)
  $form.Controls.Add($lbl)

  $lblTempo = New-Object System.Windows.Forms.Label
  $lblTempo.Location = New-Object System.Drawing.Point(16, 128)
  $lblTempo.Size = New-Object System.Drawing.Size(468, 22)
  $lblTempo.ForeColor = [System.Drawing.Color]::DimGray
  $form.Controls.Add($lblTempo)

  $script:escolha = $padrao
  $largura = [int]((468 - 8 * ($botoes.Count - 1)) / $botoes.Count)
  for ($i = 0; $i -lt $botoes.Count; $i++) {
    $b = New-Object System.Windows.Forms.Button
    $b.Text = $botoes[$i]
    $b.Tag = $i
    $b.Size = New-Object System.Drawing.Size($largura, 34)
    $b.Location = New-Object System.Drawing.Point((16 + $i * ($largura + 8)), 158)
    $b.Add_Click({ $script:escolha = [int]$this.Tag; $form.Close() })
    $form.Controls.Add($b)
    if ($i -eq $padrao) { $form.AcceptButton = $b }
  }

  $script:restante = $segundos
  $acao = $botoes[$padrao]
  $lblTempo.Text = "Sem resposta em $segundos s: $acao."
  $timer = New-Object System.Windows.Forms.Timer
  $timer.Interval = 1000
  $timer.Add_Tick({
    $script:restante--
    $lblTempo.Text = "Sem resposta em $($script:restante) s: $acao."
    if ($script:restante -le 0) { $timer.Stop(); $script:escolha = $padrao; $form.Close() }
  })
  $timer.Start()
  [void]$form.ShowDialog()
  $timer.Stop()
  $form.Dispose()
  return $script:escolha
}

# Evita duas execuções ao mesmo tempo
$mutex = New-Object System.Threading.Mutex($false, 'Local\TesouroDiretoAnalyticsAtualizacao')
if (-not $mutex.WaitOne(0)) { Write-Log 'Outra atualização já está em andamento; saindo.'; exit 0 }

try {
  Write-Log "=== Atualização local iniciada ($Repo)"

  # 1. Confirmação
  if (-not $SemPerguntar) {
    $texto = "Atualizar os dados do site agora?`n`n" +
             "Baixa o histórico do Tesouro Direto e o VNA/ETTJ da ANBIMA e envia ao GitHub, " +
             "que republica o site em alguns minutos. Leva cerca de 1 minuto aqui."
    $botoes = @('Atualizar agora', "Lembrar em $MinutosAdiar min", 'Pular hoje')
    while ($true) {
      $r = Show-Dialogo $texto $botoes 0 $SegundosResposta
      if ($r -eq 0) { Write-Log 'Confirmado (clique ou tempo esgotado).'; break }
      if ($r -eq 2) { Write-Log 'Usuário pulou a atualização de hoje.'; exit 0 }
      Write-Log "Adiado por $MinutosAdiar min."
      Start-Sleep -Seconds ($MinutosAdiar * 60)
    }
  }

  Set-Location $Repo
  $python = (Get-Command python -ErrorAction SilentlyContinue).Source
  if (-not $python) { throw 'Python não encontrado no PATH.' }

  # 2. Sincroniza com o GitHub (o robô do GitHub também grava o histórico da ANBIMA)
  if (-not $Simular) {
    Invoke-Passo 'Sincronizar com o GitHub (git pull)' 'git' @('pull', '--rebase', '--autostash', 'origin', 'main') | Out-Null
  }

  # 3. Dados
  $saida = Invoke-Passo 'Baixar CSV do Tesouro Direto' $python @('-m', 'pipeline.build_data', '--apenas-baixar')
  $dataUltima = ($saida | Where-Object { $_ -like 'DATA_ULTIMA=*' } | Select-Object -Last 1) -replace 'DATA_ULTIMA=', ''
  try {
    Invoke-Passo 'Coletar VNA e ETTJ da ANBIMA' $python @('-m', 'pipeline.anbima', '--dias', '5') | Out-Null
  } catch {
    Write-Log "AVISO: ANBIMA indisponível agora ($($_.Exception.Message)); segue só com o Tesouro."
  }

  # 4. Commit e push
  $mudancas = Invoke-Passo 'Verificar mudanças' 'git' @('status', '--porcelain', '--', 'data/tesouro', 'data/anbima')
  if (-not ($mudancas -join '').Trim()) {
    Write-Log "Nenhum dado novo (última data: $dataUltima)."
    $msgFim = "Nenhum dado novo desde a última atualização.`nÚltima data do Tesouro: $dataUltima."
  } elseif ($Simular) {
    Write-Log "Simulação: dados baixados (última data: $dataUltima), sem commit/push."
    $msgFim = "Simulação concluída (sem envio ao GitHub).`nÚltima data do Tesouro: $dataUltima."
  } else {
    Invoke-Passo 'Preparar commit' 'git' @('add', '--', 'data/tesouro', 'data/anbima') | Out-Null
    Invoke-Passo 'Commit' 'git' @('commit', '-m', "dados: Tesouro Direto até $dataUltima (atualização local)") | Out-Null
    Invoke-Passo 'Enviar ao GitHub (git push)' 'git' @('push', 'origin', 'main') | Out-Null
    Write-Log "Enviado. Última data: $dataUltima."
    $msgFim = "Dados enviados ao GitHub (Tesouro até $dataUltima).`nO site será republicado em alguns minutos."
  }
  if (-not $SemPerguntar) { [void](Show-Dialogo $msgFim @('OK') 0 15) }
  exit 0
}
catch {
  Write-Log "ERRO: $($_.Exception.Message)"
  if (-not $SemPerguntar) {
    [void](Show-Dialogo "A atualização falhou:`n$($_.Exception.Message)" @('OK') 0 600)
  }
  exit 1
}
finally {
  $mutex.ReleaseMutex()
  $mutex.Dispose()
}
