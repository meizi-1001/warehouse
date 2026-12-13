<#
.SYNOPSIS
    把数字孪生网关模块落位到 mini-wms 后端仓库（幂等：可重复执行）。

.DESCRIPTION
    做四件事：
      1) 备份 internal/api/routes.go 与 tasks.go（带时间戳，可回滚）；
      2) 把本目录下的 twin/ 拷到 <Repo>\internal\api\features\twin；
      3) 在 routes.go 里补 5 行 twin 路由 import + 5 行路由注册；
      4) 在 tasks.go 里补 1 行 import + 2 行启动任务调用；
    最后 gofmt + go build 验证。已存在的段落不会重复插入。

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\apply.ps1 -Repo "F:\实习\实习\mini-wms"

.EXAMPLE
    # 只拷模块不编译
    powershell -ExecutionPolicy Bypass -File .\apply.ps1 -Repo "D:\code\mini-wms" -SkipBuild
#>
param(
    [Parameter(Mandatory = $true)][string]$Repo,
    [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$srcTwin = Join-Path $here 'twin'
$featuresDir = Join-Path $Repo 'internal\api\features'
$dstTwin = Join-Path $featuresDir 'twin'
$routesPath = Join-Path $Repo 'internal\api\routes.go'
$tasksPath = Join-Path $Repo 'internal\api\tasks.go'
$nl = "`r`n"

# ---------- 0. 前置校验 ----------
foreach ($p in @($srcTwin, $featuresDir, $routesPath, $tasksPath)) {
    if (-not (Test-Path -LiteralPath $p)) {
        throw "路径不存在：$p`n请确认 -Repo 指向 mini-wms 仓库根目录（应有 internal\api\routes.go）"
    }
}

# ---------- 1. 备份 ----------
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Copy-Item -LiteralPath $routesPath -Destination "$routesPath.$stamp.bak" -Force
Copy-Item -LiteralPath $tasksPath -Destination "$tasksPath.$stamp.bak" -Force
Write-Host "[1/4] 已备份 routes.go / tasks.go（后缀 .$stamp.bak）" -ForegroundColor Cyan

# ---------- 2. 拷模块 ----------
if (Test-Path -LiteralPath $dstTwin) {
    Write-Host "      检测到已存在 twin 模块，按最新源码覆盖" -ForegroundColor Yellow
}
Copy-Item -LiteralPath $srcTwin -Destination $dstTwin -Recurse -Force
Write-Host "[2/4] 已拷贝模块 → internal\api\features\twin" -ForegroundColor Cyan

# ---------- 3. routes.go ----------
$routes = Get-Content -LiteralPath $routesPath -Raw -Encoding utf8

if ($routes -notmatch 'features/twin/routes/twin_warehouse') {
    $importAnchor = '"eplature/internal/api/features/wms/routes/bay/list_bays"'
    if ($routes -notmatch [regex]::Escape($importAnchor)) {
        throw "routes.go 里找不到 import 锚点：$importAnchor（项目结构可能已变，请手工按 README-2.0 第 3.3 节插入）"
    }
    $importLines = @(
        '"eplature/internal/api/features/twin/routes/twin_optimize_preview"',
        '"eplature/internal/api/features/twin/routes/twin_sensor_ingest"',
        '"eplature/internal/api/features/twin/routes/twin_snapshot"',
        '"eplature/internal/api/features/twin/routes/twin_stream"',
        '"eplature/internal/api/features/twin/routes/twin_warehouse"'
    ) | ForEach-Object { "`t$_" }
    $routes = $routes.Replace($importAnchor, (($importLines -join $nl) + $nl + "`t" + $importAnchor))
}

if ($routes -notmatch 'wms/twin/snapshot') {
    $anchor = 'r.POST("/api/v1/wms/scheduling/pool_snapshot", middleware.GetCurrentUser(), pool_snapshot.Handler)'
    if ($routes -notmatch [regex]::Escape($anchor)) {
        throw "routes.go 里找不到路由锚点（pool_snapshot 注册行），请手工按 README-2.0 第 3.3 节插入"
    }
    $routeLines = @(
        '// 数字孪生网关（只读业务库 + 读 PLC 内存标签，不写任何业务表）',
        '// 说明：stream 是 SSE，规范要求 GET，只能靠同源 Cookie 鉴权，是本项目唯一的 GET 业务接口。',
        'r.POST("/api/v1/wms/twin/warehouse", middleware.GetCurrentUser(), twin_warehouse.Handler)',
        'r.POST("/api/v1/wms/twin/snapshot", middleware.GetCurrentUser(), twin_snapshot.Handler)',
        'r.GET("/api/v1/wms/twin/stream", middleware.GetCurrentUser(), twin_stream.Handler)',
        'r.POST("/api/v1/wms/twin/sensor_ingest", middleware.GetCurrentUser(), twin_sensor_ingest.Handler)',
        'r.POST("/api/v1/wms/twin/optimize_preview", middleware.GetCurrentUser(), twin_optimize_preview.Handler)'
    ) | ForEach-Object { "`t$_" }
    $routes = $routes.Replace($anchor, $anchor + $nl + $nl + ($routeLines -join $nl))
}

Set-Content -LiteralPath $routesPath -Value $routes -Encoding utf8 -NoNewline
Write-Host "[3/4] 已更新 routes.go（import + 5 条路由）" -ForegroundColor Cyan

# ---------- 4. tasks.go ----------
$tasks = Get-Content -LiteralPath $tasksPath -Raw -Encoding utf8

if ($tasks -notmatch 'features/twin/tasks') {
    $tasksImportAnchor = '"eplature/internal/api/features/maintenance/tasks"'
    if ($tasks -notmatch [regex]::Escape($tasksImportAnchor)) {
        throw "tasks.go 里找不到 import 锚点：$tasksImportAnchor"
    }
    $tasks = $tasks.Replace($tasksImportAnchor, $tasksImportAnchor + $nl + "`ttwinTasks `"eplature/internal/api/features/twin/tasks`"")
}

if ($tasks -notmatch 'TwinSampler') {
    $callAnchor = "`ttasks.SystemStartupCheck()"
    if ($tasks -notmatch [regex]::Escape($callAnchor)) {
        throw "tasks.go 里找不到 registerStartupTasks 的 tasks.SystemStartupCheck() 调用"
    }
    $inject = $callAnchor + $nl + "`t// 数字孪生：启动传感采样协程（须在 CCS 引擎启动后，保证首帧位姿有效）" + $nl + "`ttwinTasks.TwinSampler()"
    $tasks = $tasks.Replace($callAnchor, $inject)
}

Set-Content -LiteralPath $tasksPath -Value $tasks -Encoding utf8 -NoNewline
Write-Host "[4/4] 已更新 tasks.go（启动采样协程）" -ForegroundColor Cyan

# ---------- 5. 格式化 + 编译验证 ----------
Push-Location $Repo
try {
    gofmt -w internal\api\routes.go internal\api\tasks.go internal\api\features\twin 2>$null
    if (-not $SkipBuild) {
        Write-Host "`n正在编译（go build）..." -ForegroundColor Cyan
        go build -o bin/api.exe cmd/api/main.go
        if ($LASTEXITCODE -eq 0) {
            Write-Host "`n✔ 编译通过：bin\api.exe" -ForegroundColor Green
            Write-Host "  启动后端： .\bin\api.exe   （或 npm run api:dev）" -ForegroundColor Green
            Write-Host "  验证接口： 见 README-2.0 第 8 章" -ForegroundColor Green
        } else {
            throw "编译失败，请查看上方错误；可先用 .bak 文件回滚"
        }
    }
} finally {
    Pop-Location
}

Write-Host "`n回滚方法：把 internal\api\routes.go.$stamp.bak 还原成 routes.go 即可。" -ForegroundColor DarkGray
