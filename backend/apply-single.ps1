<#
.SYNOPSIS
    数字孪生网关「单文件版」落位脚本（幂等）。

.DESCRIPTION
    只有一个 Go 文件 twin.go，做三件事：
      1) 备份 internal/api/routes.go；
      2) 把 twin.go 拷到 <Repo>\internal\api\features\twin\twin.go；
      3) 在 routes.go 里补 1 行 import + 1 行 twin.Register(r)；
    然后 gofmt + go build。重复执行不会重复插入。

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\apply-single.ps1 -Repo "F:\实习\实习\mini-wms"
#>
param(
    [Parameter(Mandatory = $true)][string]$Repo,
    [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$src = Join-Path $here 'twin.go'
$featuresDir = Join-Path $Repo 'internal\api\features'
$dstDir = Join-Path $featuresDir 'twin'
$dst = Join-Path $dstDir 'twin.go'
$routesPath = Join-Path $Repo 'internal\api\routes.go'
$nl = "`r`n"

foreach ($p in @($src, $featuresDir, $routesPath)) {
    if (-not (Test-Path -LiteralPath $p)) {
        throw "路径不存在：$p`n请确认 -Repo 指向 mini-wms 仓库根目录"
    }
}

# 1. 备份 + 拷贝
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Copy-Item -LiteralPath $routesPath -Destination "$routesPath.$stamp.bak" -Force
New-Item -ItemType Directory -Force -Path $dstDir | Out-Null
Copy-Item -LiteralPath $src -Destination $dst -Force
Write-Host "[1/3] 已拷贝 twin.go → internal\api\features\twin\twin.go（routes.go 备份 .$stamp.bak）" -ForegroundColor Cyan

# 2. routes.go：import + Register
$routes = Get-Content -LiteralPath $routesPath -Raw -Encoding utf8

if ($routes -notmatch '"eplature/internal/api/features/twin"') {
    $importAnchor = '"eplature/internal/api/features/wms/routes/bay/list_bays"'
    if ($routes -notmatch [regex]::Escape($importAnchor)) {
        throw "routes.go 找不到 import 锚点：$importAnchor"
    }
    $routes = $routes.Replace($importAnchor, "twin `"eplature/internal/api/features/twin`"" + $nl + "`t" + $importAnchor)
}

if ($routes -notmatch 'twin\.Register') {
    $routeAnchor = 'r.POST("/api/v1/wms/scheduling/pool_snapshot", middleware.GetCurrentUser(), pool_snapshot.Handler)'
    if ($routes -notmatch [regex]::Escape($routeAnchor)) {
        throw "routes.go 找不到路由锚点（pool_snapshot 注册行）"
    }
    $inject = $routeAnchor + $nl + $nl + "`t// 数字孪生网关：单文件模块，注册 5 个接口并启动采样协程" + $nl + "`ttwin.Register(r)"
    $routes = $routes.Replace($routeAnchor, $inject)
}

Set-Content -LiteralPath $routesPath -Value $routes -Encoding utf8 -NoNewline
Write-Host "[2/3] 已更新 routes.go（1 行 import + 1 行 Register）" -ForegroundColor Cyan

# 3. 格式化 + 编译
Push-Location $Repo
try {
    gofmt -w internal\api\routes.go internal\api\features\twin 2>$null
    if (-not $SkipBuild) {
        Write-Host "[3/3] 正在编译..." -ForegroundColor Cyan
        go build -o bin/api.exe cmd/api/main.go
        if ($LASTEXITCODE -ne 0) { throw "编译失败，请查看上方错误；可用 routes.go.$stamp.bak 回滚" }
        Write-Host "`n✔ 编译通过：bin\api.exe" -ForegroundColor Green
        Write-Host "  启动： .\bin\api.exe（或 npm run api:dev）" -ForegroundColor Green
        Write-Host "  前端： npm run web:dev → 登录后左侧菜单「数字孪生」" -ForegroundColor Green
    }
} finally {
    Pop-Location
}

Write-Host "`n回滚：把 internal\api\routes.go.$stamp.bak 还原为 routes.go，并删除 internal\api\features\twin 目录。" -ForegroundColor DarkGray
