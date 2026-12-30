#Requires -Version 7
#Requires -RunAsAdministrator
# Runs the deployed server's admin CLI against the live database. From an admin terminal:
#   pwsh -File deploy\windows\cairn.ps1 pair-code
#   pwsh -File deploy\windows\cairn.ps1 devices
#   pwsh -File deploy\windows\cairn.ps1 revoke <device-id>
. (Join-Path $PSScriptRoot 'common.ps1')

$env:CAIRN_DATA_DIR = $DataDir
& $NodeExe (Join-Path $AppDir 'apps\server\src\cli.ts') @args
exit $LASTEXITCODE
