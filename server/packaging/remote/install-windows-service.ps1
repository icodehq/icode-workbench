param(
  [Parameter(Mandatory = $true)][string]$Launcher,
  [Parameter(Mandatory = $true)][string]$ProfileDir,
  [Parameter(Mandatory = $true)][string]$RuntimeRoot,
  [string]$Version = "dev"
)
$ErrorActionPreference = "Stop"
$argsLine = "manager --host-mode --profile-dir `"$ProfileDir`" --runtime-root `"$RuntimeRoot`" --version `"$Version`""
sc.exe create icode-runtime binPath= "`"$Launcher`" $argsLine" start= auto DisplayName= "iCode runtime"
sc.exe description icode-runtime "iCode remote host runtime manager (detached session daemon slots)"
sc.exe failure icode-runtime reset= 86400 actions= restart/2000/restart/5000/restart/10000
Write-Host "Installed icode-runtime service. Start with: sc.exe start icode-runtime"
