# Compare the Windows shell icon and product metadata from a built executable.
param(
  [Parameter(Mandatory=$true)][string]$Executable,
  [string]$Evidence
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$exe = (Get-Item -LiteralPath $Executable).FullName
$details = & node (Join-Path $PSScriptRoot 'verify-win-icon.cjs') $exe
if (!$details) { throw "Missing executable icon manifest" }
$frames = $details | ConvertFrom-Json
$actual = [Drawing.Icon]::ExtractAssociatedIcon($exe)
if (!$actual) { throw "Cannot extract application icon" }
function Get-KivoIconDigest([Drawing.Icon]$Icon,[string]$Name) {
  $image = $Icon.ToBitmap()
  $stream = [IO.MemoryStream]::new()
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    $image.Save($stream,[Drawing.Imaging.ImageFormat]::Png)
    if ($Evidence) {
      $file = Join-Path $Evidence "$Name.png"
      if (Test-Path -LiteralPath $file) { throw "Evidence already present" }
      [IO.File]::WriteAllBytes($file,$stream.ToArray())
    }
    return [BitConverter]::ToString($sha.ComputeHash($stream.ToArray())).Replace('-','').ToLowerInvariant()
  } finally { $sha.Dispose(); $image.Dispose(); $stream.Dispose() }
}
try {
  if ($Evidence) { New-Item -ItemType Directory -Path $Evidence -ErrorAction Stop | Out-Null }
  $got = Get-KivoIconDigest $actual 'actual'
  if ($Evidence) { $details | Set-Content -LiteralPath (Join-Path $Evidence 'frames.json') -Encoding UTF8 }
  $meta = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
  $record = [ordered]@{
    executable = [IO.Path]::GetFileName($exe)
    product = $meta.ProductName
    description = $meta.FileDescription
    fileVersion = $meta.FileVersion
    productVersion = $meta.ProductVersion
    iconWidth = $actual.Width
    shellPreview = $got
    sizes = $frames.sizes.width
    passed = ($frames.passed -and $meta.ProductName -eq 'Kivo')
  }
  $log = $record | ConvertTo-Json
  if ($Evidence) { $log | Set-Content -LiteralPath (Join-Path $Evidence 'check.json') -Encoding UTF8 }
  Write-Output $log
  if (!$record.passed) { throw "Windows icon or product name mismatch" }
} finally { $actual.Dispose() }
