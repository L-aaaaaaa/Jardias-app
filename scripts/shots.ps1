# 一次截三张：角色列表（默认页）、对话、上下文。
# 用法：npm run shots -- <角色名> [前缀]
param(
  [Parameter(Mandatory = $true)][string]$Character,
  [string]$Prefix = "shot",
  [int]$Port = 8090
)

$ErrorActionPreference = "Stop"
$script = Join-Path $PSScriptRoot "screenshot.ps1"

& $script -OutFile "$Prefix-list.png" -Port $Port
& $script -Character $Character -OutFile "$Prefix-chat.png" -Port $Port
& $script -Character $Character -OutFile "$Prefix-context.png" -Port $Port -View "context"

Write-Output "三张截图：$Prefix-list.png / $Prefix-chat.png / $Prefix-context.png"
