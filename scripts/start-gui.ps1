# 启动佳递叶思 GUI：起服务、等就绪、开浏览器。
#
# 用法：在仓库根目录运行 `npm run web`，或在 Windows 上双击启动脚本
# 可选环境变量：PORT（默认 8090）、JARDIAS_NO_BROWSER=1（不自动开浏览器）

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

# 机器上装了两个 node（22 和 24），而 PATH 顺序不一定是我们要的那个。
# 这里按"版本是否 >= 24"挑，而不是按"命令是否存在"挑。
function Get-NodeMajor([string]$exe) {
  try {
    $version = (& $exe --version) -replace "^v", ""
    return [int]($version.Split(".")[0])
  } catch {
    return 0
  }
}

$candidates = @()
$onPath = Get-Command node -All -ErrorAction SilentlyContinue
foreach ($item in $onPath) { $candidates += $item.Source }
$candidates += "D:\B\NodeJS24\node-v24.23.0-win-x64\node.exe"

$nodeExe = $null
foreach ($candidate in ($candidates | Select-Object -Unique)) {
  if (-not (Test-Path $candidate)) { continue }
  if ((Get-NodeMajor $candidate) -ge 24) {
    $nodeExe = $candidate
    break
  }
}

if (-not $nodeExe) {
  Write-Host "没有找到 node >= 24。当前的 node 是：" -ForegroundColor Red
  foreach ($candidate in ($candidates | Select-Object -Unique)) {
    if (Test-Path $candidate) { Write-Host ("  " + $candidate + " -> " + (& $candidate --version)) }
  }
  Read-Host "按回车退出"
  exit 1
}

$nodeDirectory = Split-Path -Parent $nodeExe
$env:PATH = "$nodeDirectory;$env:PATH"
Write-Host ("使用 node：" + (& $nodeExe --version) + " （" + $nodeExe + "）") -ForegroundColor DarkGray

$port = if ($env:PORT) { [int]$env:PORT } else { 8090 }
$url = "http://127.0.0.1:$port"

# 从资源管理器双击启动时一般能继承用户环境变量；这里再兜一层，
# 免得在旧会话里设过变量、Explorer 还没刷新时找不到密钥。
if (-not $env:DEEPSEEK_API_KEY) {
  foreach ($scope in @("User", "Machine")) {
    $candidate = [Environment]::GetEnvironmentVariable("DEEPSEEK_API_KEY", $scope)
    if ($candidate) {
      $env:DEEPSEEK_API_KEY = $candidate
      Write-Host "已从 $scope 作用域读到 DEEPSEEK_API_KEY。" -ForegroundColor DarkGray
      break
    }
  }
}

# 审批开关、DSH 桥 token 与看门狗间隔不在 preferences.json 里；
# 从资源管理器/旧会话启动时，必须由启动器显式带进子进程，否则重启就会丢。
foreach ($name in @("JARDIAS_APPROVALS_DISABLED", "JARDIAS_DSH_BRIDGE_TOKEN", "JARDIAS_WATCHDOG_SECONDS")) {
  if ([Environment]::GetEnvironmentVariable($name, "Process")) { continue }
  foreach ($scope in @("User", "Machine")) {
    $candidate = [Environment]::GetEnvironmentVariable($name, $scope)
    if ($candidate) {
      [Environment]::SetEnvironmentVariable($name, $candidate, "Process")
      Write-Host "已从 $scope 作用域读到 $name。" -ForegroundColor DarkGray
      break
    }
  }
}

# 端口残留：上一次没关干净会让新进程起不来，先清掉。
$stale = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
if ($stale) {
  Write-Host "端口 $port 被占用，先停掉残留进程…" -ForegroundColor Yellow
  $stale | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 300
}

Write-Host "佳递叶思 · 启动中（目录：$root）" -ForegroundColor Cyan
if (-not $env:DEEPSEEK_API_KEY) {
  Write-Host "提示：环境变量 DEEPSEEK_API_KEY 未设置，将使用回声 IPU（回复是模板，不是真实模型）。" -ForegroundColor Yellow
}
if ($env:JARDIAS_APPROVALS_DISABLED -eq "1") {
  Write-Host "审批已关闭（JARDIAS_APPROVALS_DISABLED=1）。" -ForegroundColor Yellow
}

$serverProcess = Start-Process -FilePath $nodeExe -ArgumentList "src/server/main.ts" -WorkingDirectory $root -NoNewWindow -PassThru

$ready = $false
for ($attempt = 0; $attempt -lt 80; $attempt++) {
  Start-Sleep -Milliseconds 250
  if ($serverProcess.HasExited) { break }
  try {
    $probe = Invoke-WebRequest "$url/api/runtime" -UseBasicParsing -TimeoutSec 2
    if ($probe.StatusCode -eq 200) { $ready = $true; break }
  } catch {
    # 还没起来，继续等
  }
}

if (-not $ready) {
  Write-Host "服务没能起来，看看上面的报错。" -ForegroundColor Red
  Read-Host "按回车退出"
  exit 1
}

Write-Host "已就绪：$url" -ForegroundColor Green
if ($env:JARDIAS_NO_BROWSER -ne "1") {
  Start-Process $url
}

Write-Host "关掉这个窗口即停止服务。" -ForegroundColor DarkGray
Wait-Process -Id $serverProcess.Id
