param(
  [string]$ProjectDir = "C:\Users\ug1ra\Documents\New project",
  [string]$BackendPort = "3011",
  [string]$CloudflaredPath = "C:\Users\ug1ra\AppData\Local\Microsoft\WinGet\Packages\Cloudflare.cloudflared_Microsoft.Winget.Source_8wekyb3d8bbwe\cloudflared.exe",
  [string]$NamedTunnel = "",
  [string]$NamedTunnelHostname = "",
  [string]$WorkerDir = "",
  [switch]$UpdateWorkerSecret,
  [string]$PagesProjectName = "",
  [switch]$UpdatePagesSecret,
  [switch]$RedeployPagesAfterSecretUpdate,
  [string]$PagesBranch = "main",
  [switch]$VerifyPagesHealth,
  [int]$PagesHealthRetryCount = 2
)

$ErrorActionPreference = "Stop"

function Wait-For-Health {
  param([string]$Url, [int]$TimeoutSeconds = 45)

  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    try {
      $response = Invoke-RestMethod -Uri $Url -Method Get -TimeoutSec 3
      if ($response.ok) {
        return
      }
    } catch {
      Start-Sleep -Seconds 1
    }
  }

  throw "Timed out waiting for $Url"
}

function Wait-For-TunnelUrl {
  param([string]$LogPath, [int]$TimeoutSeconds = 60)

  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-Path $LogPath) {
      $content = Get-Content -LiteralPath $LogPath -Raw -ErrorAction SilentlyContinue
      $match = [regex]::Match($content, "https://[a-z0-9-]+\.trycloudflare\.com")
      if ($match.Success) {
        return $match.Value
      }
    }
    Start-Sleep -Seconds 1
  }

  throw "Timed out waiting for Cloudflare Tunnel URL. Check $LogPath"
}

function Set-FrontendApiBase {
  param([string]$FrontendDir, [string]$ApiBaseUrl)

  $envPath = Join-Path $FrontendDir ".env.local"
  Set-Content -LiteralPath $envPath -Value "VITE_API_BASE_URL=$ApiBaseUrl" -Encoding UTF8
}

function Update-PagesSecret {
  param(
    [string]$FrontendDir,
    [string]$ProjectName,
    [string]$TunnelUrl
  )

  Write-Host "Updating Cloudflare Pages BACKEND_BASE_URL secret for $ProjectName..."
  Push-Location $FrontendDir
  try {
    $TunnelUrl | npx wrangler pages secret put BACKEND_BASE_URL --project-name $ProjectName
  } finally {
    Pop-Location
  }
}

function Redeploy-PagesProduction {
  param(
    [string]$FrontendDir,
    [string]$ProjectName,
    [string]$Branch
  )

  $distDir = Join-Path $FrontendDir "dist"
  if (-not (Test-Path $distDir)) {
    Write-Host "dist not found, running frontend production build first..."
    Push-Location $FrontendDir
    try {
      npm run build
    } finally {
      Pop-Location
    }
  }

  Write-Host "Redeploying Cloudflare Pages project $ProjectName on branch $Branch..."
  Push-Location $FrontendDir
  try {
    npx wrangler pages deploy dist --project-name $ProjectName --branch $Branch
  } finally {
    Pop-Location
  }
}

function Test-PagesApiHealth {
  param(
    [string]$ProjectName,
    [string]$ExpectedTunnelUrl,
    [int]$TimeoutSeconds = 20
  )

  $healthUrl = "https://$ProjectName-dvy.pages.dev/api/health"
  try {
    $response = Invoke-RestMethod -Uri $healthUrl -Method Get -TimeoutSec $TimeoutSeconds
    if ($response.ok) {
      return $true
    }
  } catch {
    $message = $_.Exception.Message
    if ($message) {
      Write-Warning "Pages health check failed: $message"
    }
  }

  Write-Warning "Pages health check is not healthy yet for $healthUrl"
  if ($ExpectedTunnelUrl) {
    Write-Host "Expected backend tunnel: $ExpectedTunnelUrl"
  }
  return $false
}

if (-not (Test-Path $CloudflaredPath)) {
  throw "cloudflared.exe not found at $CloudflaredPath"
}

$backendDir = Join-Path $ProjectDir "backend"
$frontendDir = Join-Path $ProjectDir "frontend"
$logDir = Join-Path $ProjectDir ".tmp"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$tunnelLog = Join-Path $logDir "cloudflared-tunnel.log"
Remove-Item -LiteralPath $tunnelLog -ErrorAction SilentlyContinue

Write-Host "Starting backend..."
Start-Process powershell -ArgumentList "-NoExit", "-ExecutionPolicy", "Bypass", "-Command", "cd '$backendDir'; npm run dev" -WindowStyle Normal
Wait-For-Health -Url "http://localhost:$BackendPort/health"

if ($NamedTunnel -and $NamedTunnelHostname) {
  Write-Host "Starting named Cloudflare Tunnel: $NamedTunnel -> $NamedTunnelHostname ..."
  Start-Process powershell -ArgumentList "-NoExit", "-ExecutionPolicy", "Bypass", "-Command", "& '$CloudflaredPath' tunnel run $NamedTunnel" -WindowStyle Normal
  $tunnelUrl = "https://$NamedTunnelHostname"
  Write-Host "Tunnel URL (fixed): $tunnelUrl"
} else {
  Write-Host "Starting Cloudflare quick tunnel..."
  Start-Process powershell -ArgumentList "-NoExit", "-ExecutionPolicy", "Bypass", "-Command", "& '$CloudflaredPath' tunnel --url http://localhost:$BackendPort *>&1 | Tee-Object -FilePath '$tunnelLog'" -WindowStyle Normal
  $tunnelUrl = Wait-For-TunnelUrl -LogPath $tunnelLog
  Write-Host "Tunnel URL: $tunnelUrl"
}

Set-FrontendApiBase -FrontendDir $frontendDir -ApiBaseUrl $tunnelUrl
Write-Host "Updated frontend .env.local"

if ($UpdateWorkerSecret) {
  if ([string]::IsNullOrWhiteSpace($WorkerDir)) {
    $WorkerDir = Join-Path $ProjectDir "cloudflare\api-proxy"
  }

  if (-not (Test-Path $WorkerDir)) {
    throw "Worker directory not found: $WorkerDir"
  }

  Write-Host "Updating Cloudflare Worker BACKEND_BASE_URL secret..."
  Push-Location $WorkerDir
  try {
    $tunnelUrl | npx wrangler secret put BACKEND_BASE_URL
  } finally {
    Pop-Location
  }
}

if ($UpdatePagesSecret) {
  if ([string]::IsNullOrWhiteSpace($PagesProjectName)) {
    throw "PagesProjectName is required when using -UpdatePagesSecret"
  }

  Update-PagesSecret -FrontendDir $frontendDir -ProjectName $PagesProjectName -TunnelUrl $tunnelUrl

  if ($RedeployPagesAfterSecretUpdate) {
    Redeploy-PagesProduction -FrontendDir $frontendDir -ProjectName $PagesProjectName -Branch $PagesBranch
  }

  if ($VerifyPagesHealth) {
    $healthy = $false
    for ($attempt = 1; $attempt -le $PagesHealthRetryCount; $attempt++) {
      Write-Host "Verifying Cloudflare Pages production health (attempt $attempt/$PagesHealthRetryCount)..."
      Start-Sleep -Seconds 5
      if (Test-PagesApiHealth -ProjectName $PagesProjectName -ExpectedTunnelUrl $tunnelUrl) {
        $healthy = $true
        break
      }

      if ($attempt -lt $PagesHealthRetryCount) {
        Write-Warning "Pages production is still unhealthy. Re-syncing secret and redeploying production..."
        Update-PagesSecret -FrontendDir $frontendDir -ProjectName $PagesProjectName -TunnelUrl $tunnelUrl
        if ($RedeployPagesAfterSecretUpdate) {
          Redeploy-PagesProduction -FrontendDir $frontendDir -ProjectName $PagesProjectName -Branch $PagesBranch
        }
      }
    }

    if (-not $healthy) {
      Write-Warning "Pages production still did not pass health verification after $PagesHealthRetryCount attempts."
    } else {
      Write-Host "Pages production health verified."
    }
  }
}

Write-Host "Starting frontend..."
Start-Process powershell -ArgumentList "-NoExit", "-ExecutionPolicy", "Bypass", "-Command", "cd '$frontendDir'; npm run dev" -WindowStyle Normal

Write-Host ""
Write-Host "Ready."
Write-Host "Local backend: http://localhost:$BackendPort/health"
Write-Host "Tunnel backend: $tunnelUrl/health"
Write-Host "Frontend URL: check the Frontend terminal for Vite Local URL."
if ($UpdatePagesSecret) {
  Write-Host "Pages project updated: $PagesProjectName"
  if ($RedeployPagesAfterSecretUpdate) {
    Write-Host "Pages production redeployed on branch: $PagesBranch"
  }
}
