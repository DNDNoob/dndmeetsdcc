# "NPC Voices OFF" desktop shortcut: stops NPC voices and unloads the Ollama model to free memory.
param([switch]$KeepModels)
$ErrorActionPreference = 'Continue'
# Stop the run.cmd loop first (so it can't restart node), then node itself.
Get-CimInstance Win32_Process -Filter "Name = 'cmd.exe'" | Where-Object { $_.CommandLine -like '*npc-voices*run.cmd*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -like '*npc-voices*index.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
# Through the main PC's job queue (OLLAMA_URL path /ollama...) nothing is unloaded: the queue manages memory.
$envNpc = Join-Path $PSScriptRoot '..\..\.env.npc'
$ollama = $env:OLLAMA_URL
if (-not $ollama -and (Test-Path $envNpc)) {
  $line = Get-Content $envNpc | Where-Object { $_ -match '^\s*OLLAMA_URL\s*=' } | Select-Object -First 1
  if ($line) { $ollama = ($line -split '=', 2)[1].Trim().Trim('"').Trim("'") }
}
if (-not $ollama) { $ollama = 'http://127.0.0.1:11434' }
$viaQueue = $ollama -match '^https?://[^/]+/ollama(-[^/]+)?/?$'
if (-not $KeepModels -and -not $viaQueue) {
  try {
    $loaded = (Invoke-RestMethod -Uri "$ollama/api/ps" -TimeoutSec 5).models
    foreach ($m in $loaded) {
      Invoke-RestMethod -Uri "$ollama/api/generate" -Method Post -ContentType 'application/json' -TimeoutSec 30 `
        -Body (@{ model = $m.name; keep_alive = 0 } | ConvertTo-Json) | Out-Null
    }
  } catch {
    # Ollama isn't running, so nothing is loaded
  }
}
if (-not $KeepModels) { Write-Host 'NPC voices is off.' }
