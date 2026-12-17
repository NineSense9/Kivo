import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * Extracts the real app icons of locally installed agent clients (Windows) into ~/.kivo/icons/<type>.png.
 * Sources, in priority order: bundled .ico/.png assets, MSIX/Store package logos, then the exe's jumbo shell icon.
 */

export const ICON_DIR = path.join(os.homedir(), ".kivo", "icons");
const ICON_CACHE_VERSION = "v2";

const PS_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System; using System.Drawing; using System.Runtime.InteropServices;
public static class KivoIcon {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct SHFILEINFO { public IntPtr hIcon; public int iIcon; public uint dwAttributes;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string szDisplayName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=80)] public string szTypeName; }
  [DllImport("shell32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SHGetFileInfo(string p, uint a, ref SHFILEINFO s, uint cb, uint f);
  [DllImport("shell32.dll")] static extern int SHGetImageList(int i, ref Guid riid, out IntPtr ppv);
  [DllImport("comctl32.dll")] static extern IntPtr ImageList_GetIcon(IntPtr himl, int i, int flags);
  [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr h);
  public static Bitmap Jumbo(string path) {
    var info = new SHFILEINFO();
    SHGetFileInfo(path, 0, ref info, (uint)Marshal.SizeOf(info), 0x4000);
    var iid = new Guid("46EB5926-582E-4017-9FDF-E8998DAA0950");
    IntPtr list; SHGetImageList(4, ref iid, out list);
    IntPtr h = ImageList_GetIcon(list, info.iIcon, 1);
    var bmp = (Bitmap)Icon.FromHandle(h).ToBitmap().Clone();
    DestroyIcon(h); return bmp;
  }
}
"@

function Crop([System.Drawing.Bitmap]$b) {
  $minX = $b.Width; $minY = $b.Height; $maxX = -1; $maxY = -1
  for ($y = 0; $y -lt $b.Height; $y += 1) { for ($x = 0; $x -lt $b.Width; $x += 1) {
    if ($b.GetPixel($x, $y).A -gt 8) { if ($x -lt $minX) { $minX = $x }; if ($y -lt $minY) { $minY = $y }; if ($x -gt $maxX) { $maxX = $x }; if ($y -gt $maxY) { $maxY = $y } } } }
  if ($maxX -lt 0) { return $b }
  $w = $maxX - $minX + 1; $h = $maxY - $minY + 1; $s = [Math]::Max($w, $h)
  $out = New-Object System.Drawing.Bitmap $s, $s
  $g = [System.Drawing.Graphics]::FromImage($out)
  $g.DrawImage($b, [int](($s - $w) / 2), [int](($s - $h) / 2), (New-Object System.Drawing.Rectangle $minX, $minY, $w, $h), [System.Drawing.GraphicsUnit]::Pixel)
  $g.Dispose(); return $out
}

function Save([System.Drawing.Image]$img, [string]$dest) {
  $out = New-Object System.Drawing.Bitmap 96, 96
  $g = [System.Drawing.Graphics]::FromImage($out)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.DrawImage($img, 0, 0, 96, 96)
  $g.Dispose(); $out.Save($dest, [System.Drawing.Imaging.ImageFormat]::Png); $out.Dispose()
}

function FromFile([string]$file, [string]$dest) {
  if (-not (Test-Path $file)) { return $false }
  $ext = [IO.Path]::GetExtension($file).ToLower()
  try {
    if ($ext -eq '.png') { $img = [System.Drawing.Image]::FromFile($file); $bmp = New-Object System.Drawing.Bitmap $img; $img.Dispose(); Save (Crop $bmp) $dest; $bmp.Dispose(); return $true }
    if ($ext -eq '.ico') {
      foreach ($s in 256, 128, 64, 48) { try { $ic = New-Object System.Drawing.Icon $file, $s, $s; $bmp = $ic.ToBitmap(); if ($bmp.Width -ge 32) { Save (Crop $bmp) $dest; return $true } } catch {} }
    }
    if ($ext -eq '.exe') { $bmp = [KivoIcon]::Jumbo($file); if ($bmp) { Save (Crop $bmp) $dest; return $true } }
  } catch {}
  return $false
}

function Largest([string[]]$dirs, [string]$pattern, [bool]$allowUnplated = $false) {
  $files = foreach ($d in $dirs) { if ($d -and (Test-Path $d)) { Get-ChildItem $d -Recurse -Depth 2 -Filter $pattern -ErrorAction SilentlyContinue } }
  $filtered = if ($allowUnplated) {
    $files | Where-Object { $_.Name -notmatch 'contrast|lightunplated' }
  } else {
    $files | Where-Object { $_.Name -notmatch 'contrast|light|unplated' }
  }
  ($filtered | Sort-Object Length -Descending | Select-Object -First 1).FullName
}

function ShortcutTarget([string]$name) {
  $roots = @("$env:APPDATA\Microsoft\Windows\Start Menu\Programs", "$env:ProgramData\Microsoft\Windows\Start Menu\Programs")
  $lnk = Get-ChildItem $roots -Recurse -Filter "$name.lnk" -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($lnk) { return (New-Object -ComObject WScript.Shell).CreateShortcut($lnk.FullName).TargetPath }
  return $null
}

$dir = $args[0]
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$result = @{}

# Antigravity
$agyExe = Join-Path $env:LOCALAPPDATA 'Programs\antigravity\Antigravity.exe'
$agyIco = Join-Path $env:LOCALAPPDATA 'Programs\antigravity\resources\app.asar.unpacked\icon.ico'
if (-not (Test-Path $agyExe)) { $t = ShortcutTarget 'Antigravity'; if ($t) { $agyExe = $t; $agyIco = Join-Path (Split-Path $t) 'resources\app.asar.unpacked\icon.ico' } }
$dest = Join-Path $dir 'antigravity.png'
if ((FromFile $agyIco $dest) -or (FromFile $agyExe $dest)) { $result.antigravity = $dest }

# WorkBuddy
$wbExe = ShortcutTarget 'WorkBuddy'
if ($wbExe) {
  $wbDir = Split-Path $wbExe
  $logo = Largest @((Join-Path $wbDir 'Assets')) 'Square150x150Logo*.png'
  if (-not $logo) { $logo = Largest @((Join-Path $wbDir 'Assets')) 'Square44x44Logo*.png' }
  $dest = Join-Path $dir 'workbuddy.png'
  if ((FromFile $logo $dest) -or (FromFile $wbExe $dest)) { $result.workbuddy = $dest }
}

# Codex (Microsoft Store / MSIX package — prefer crisp unplated 256px icon over padded Start tile)
$pkg = Get-AppxPackage -Name 'OpenAI.Codex' | Select-Object -First 1
if ($pkg) {
  $loc = $pkg.InstallLocation
  $logo = Largest @((Join-Path $loc 'Assets'), (Join-Path $loc 'assets'), (Join-Path $loc 'images')) '*Square44x44Logo*targetsize-256*unplated*.png' $true
  if (-not $logo) { $logo = Largest @((Join-Path $loc 'Assets'), (Join-Path $loc 'assets'), (Join-Path $loc 'images')) '*Square44x44Logo*targetsize-256*.png' $true }
  if (-not $logo) { $logo = Largest @((Join-Path $loc 'Assets'), (Join-Path $loc 'assets'), (Join-Path $loc 'images')) '*Square150x150Logo*.png' $false }
  if (-not $logo) { $logo = Largest @((Join-Path $loc 'Assets'), (Join-Path $loc 'assets'), (Join-Path $loc 'images')) '*Logo*.png' $false }
  $dest = Join-Path $dir 'codex.png'
  $exe = Get-ChildItem $loc -Recurse -Depth 2 -Filter 'Codex.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ((FromFile $logo $dest) -or ($exe -and (FromFile $exe.FullName $dest))) { $result.codex = $dest }
}

$result | ConvertTo-Json -Compress
`;

function runPowerShell(script: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    const file = path.join(os.tmpdir(), `kivo-icons-${process.pid}.ps1`);
    fs.writeFileSync(file, "\ufeff" + script, "utf8");
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file, ...args],
      { windowsHide: true, timeout: 60_000, maxBuffer: 1024 * 1024 },
      (_err, stdout) => {
        fs.rm(file, { force: true }, () => undefined);
        resolve(stdout ?? "");
      }
    );
  });
}

export async function extractAgentIcons(force = false): Promise<Record<string, string>> {
  if (process.platform !== "win32") return listCachedIcons();
  await fsp.mkdir(ICON_DIR, { recursive: true });
  const verFile = path.join(ICON_DIR, ".version");
  const verMatch = (() => {
    try {
      return fs.readFileSync(verFile, "utf8").trim() === ICON_CACHE_VERSION;
    } catch {
      return false;
    }
  })();
  const cached = await listCachedIcons();
  const fresh =
    verMatch &&
    Object.values(cached).some((file) => {
      try {
        return Date.now() - fs.statSync(file).mtimeMs < 7 * 24 * 3600_000;
      } catch {
        return false;
      }
    });
  if (!force && fresh && Object.keys(cached).length > 0) return cached;
  const out = await runPowerShell(PS_SCRIPT, [ICON_DIR]);
  await fsp.writeFile(verFile, ICON_CACHE_VERSION, "utf8").catch(() => undefined);
  try {
    const parsed = JSON.parse(out.trim().split(/\r?\n/).pop() ?? "{}") as Record<string, string>;
    return { ...cached, ...parsed };
  } catch {
    return listCachedIcons();
  }
}

export async function listCachedIcons(): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  try {
    for (const f of await fsp.readdir(ICON_DIR)) {
      if (f.endsWith(".png")) result[f.replace(/\.png$/, "")] = path.join(ICON_DIR, f);
    }
  } catch {
    /* no icons yet */
  }
  return result;
}
