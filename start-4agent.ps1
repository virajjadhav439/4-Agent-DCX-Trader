$root = "C:\Projects\4 Agent AI Trader"
Set-Location $root
New-Item -ItemType Directory -Force -Path "$root\logs" | Out-Null

# Stop any prior jobs from this script
Get-Job -Name "4agent-backend","4agent-frontend" -ErrorAction SilentlyContinue | Stop-Job -PassThru | Remove-Job -Force

$env:NODE_OPTIONS = "--max-old-space-size=1024"

Start-Job -Name "4agent-backend" -ScriptBlock {
  param($dir, $nodeOpts)
  Set-Location $dir
  $env:NODE_OPTIONS = $nodeOpts
  npm --workspace=apps/backend run start *>&1 | Tee-Object -FilePath "$dir\logs\backend.log"
} -ArgumentList $root, "--max-old-space-size=1024" | Out-Null

Start-Job -Name "4agent-frontend" -ScriptBlock {
  param($dir)
  Set-Location $dir
  npm --workspace=apps/frontend run dev *>&1 | Tee-Object -FilePath "$dir\logs\frontend.log"
} -ArgumentList $root | Out-Null

Start-Sleep -Seconds 3
Get-Job -Name "4agent-backend","4agent-frontend" | Format-Table Name, State, HasMoreData -AutoSize
Write-Host "Backend: http://127.0.0.1:4200 | Frontend: http://127.0.0.1:5173"
Write-Host "Tail logs in this terminal: Get-Content .\logs\backend.log -Wait -Tail 30"