param(
  [Parameter(Mandatory = $true)]
  [ValidatePattern('^[a-p]{32}$')]
  [string]$ExtensionId,
  [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$manifestPath = Join-Path $env:APPDATA 'Motrix\bridge\manifests\chrome.json'
if (-not (Test-Path -LiteralPath $manifestPath)) {
  throw "Motrix Chrome bridge manifest was not found: $manifestPath"
}

$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
if ($manifest.name -ne 'app.motrix.bridge') {
  throw "Unexpected native host in manifest: $($manifest.name)"
}

$origin = "chrome-extension://$ExtensionId/"
$origins = @($manifest.allowed_origins | Where-Object { $_ })
if ($Remove) {
  $updated = @($origins | Where-Object { $_ -ne $origin })
} elseif ($origin -in $origins) {
  Write-Output "Origin already allowed: $origin"
  exit 0
} else {
  $updated = @($origins) + $origin
}

$backup = "$manifestPath.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
Copy-Item -LiteralPath $manifestPath -Destination $backup
$manifest.allowed_origins = $updated
$json = $manifest | ConvertTo-Json -Depth 8
[System.IO.File]::WriteAllText($manifestPath, $json + [Environment]::NewLine, [System.Text.UTF8Encoding]::new($false))
Write-Output "Updated Motrix bridge origin list. Backup: $backup"
