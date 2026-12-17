# 用无头 Edge 截一张页面，给开发期自检用。
# 用法：npm run shot -- <角色名> [输出文件]
param(
  [string]$Character = "",
  [string]$OutFile = "shot.png",
  [int]$Width = 1280,
  [int]$Height = 900,
  [int]$Port = 8090,
  [string]$View = ""
)

$ErrorActionPreference = "Stop"
$edge = @(
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1

if (-not $edge) { throw "没找到 Edge 或 Chrome" }

$outPath = if ([System.IO.Path]::IsPathRooted($OutFile)) { $OutFile } else { Join-Path (Get-Location) $OutFile }
$url = "http://127.0.0.1:$Port/"
if ($Character) { $url += "?character=" + [uri]::EscapeDataString($Character) }
if ($View) { $url += $(if ($Character) { "&" } else { "?" }) + "view=" + [uri]::EscapeDataString($View) }

& $edge --headless=new --disable-gpu --hide-scrollbars `
  --window-size="$Width,$Height" --virtual-time-budget=4000 `
  --screenshot="$outPath" --user-data-dir="$env:TEMP\edge-shot-profile" $url 2>&1 |
  Where-Object { $_ -match "written to file" }
Write-Output "截图: $OutFile"


