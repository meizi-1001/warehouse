<#
.SYNOPSIS
    把「去宝信 + 数字孪生分类」的前端补丁应用到 mini-wms/web（幂等，自动备份）。

.DESCRIPTION
    本目录是补丁快照，结构与 mini-wms/web 对齐：
        index.html
        src/stores/app.ts
        src/layout/index.vue
        src/router/index.ts
        src/views/wms/side-menu.vue
        src/views/wms/twin/index.vue
        public/twin/**                      ← 孪生页面（含本地 three.js）

    脚本做的事：
      1) 覆盖前把将被修改/新增的文件备份到 <Repo>\web\.patch-backup\<时间戳>\；
      2) 按上述结构拷贝到 <Repo>\web\；
      3) 提示后续验证命令（npm run web:build）。

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\apply-web.ps1 -Repo "F:\实习\实习\mini-wms"

.EXAMPLE
    # 只拷贝不提示（CI/批量）
    powershell -ExecutionPolicy Bypass -File .\apply-web.ps1 -Repo "D:\code\mini-wms" -Quiet
#>
param(
    [Parameter(Mandatory = $true)][string]$Repo,
    [switch]$Quiet
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$webRoot = Join-Path $Repo 'web'
if (-not (Test-Path -LiteralPath (Join-Path $webRoot 'src'))) {
    throw "目标不是 mini-wms 仓库：$Repo（应有 web\src 目录）"
}

# 需要落位的文件（相对 web/ 的路径）
$files = @(
    'index.html',
    'src\stores\app.ts',
    'src\layout\index.vue',
    'src\router\index.ts',
    'src\views\wms\side-menu.vue',
    'src\views\wms\twin\index.vue'
)

# 1. 备份
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backup = Join-Path $webRoot ".patch-backup\$stamp"
New-Item -ItemType Directory -Force -Path $backup | Out-Null
foreach ($rel in $files) {
    $src = Join-Path $webRoot $rel
    if (Test-Path -LiteralPath $src) {
        $dst = Join-Path $backup $rel
        New-Item -ItemType Directory -Force -Path (Split-Path $dst -Parent) | Out-Null
        Copy-Item -LiteralPath $src -Destination $dst -Force
    }
}
if (Test-Path -LiteralPath (Join-Path $webRoot 'public\twin')) {
    Copy-Item -Recurse -Force -Path (Join-Path $webRoot 'public\twin') -Destination (Join-Path $backup 'public')
}
Write-Host "[1/3] 已备份到 web\.patch-backup\$stamp" -ForegroundColor Cyan

# 2. 拷贝补丁文件
foreach ($rel in $files) {
    $from = Join-Path $here $rel
    $to = Join-Path $webRoot $rel
    if (-not (Test-Path -LiteralPath $from)) { throw "补丁文件缺失：$from" }
    New-Item -ItemType Directory -Force -Path (Split-Path $to -Parent) | Out-Null
    Copy-Item -LiteralPath $from -Destination $to -Force
    Write-Host "      覆盖 $rel"
}

# 3. 拷贝孪生页面目录
$fromTwin = Join-Path $here 'public\twin'
$toTwin = Join-Path $webRoot 'public\twin'
if (Test-Path -LiteralPath $fromTwin) {
    if (Test-Path -LiteralPath $toTwin) { Remove-Item -Recurse -Force $toTwin }
    Copy-Item -Recurse -Force -Path $fromTwin -Destination (Join-Path $webRoot 'public')
    Write-Host "      新增 public\twin（孪生页面 + three.js）"
}
Write-Host "[2/3] 前端补丁已应用" -ForegroundColor Cyan

if (-not $Quiet) {
    Write-Host @"

[3/3] 请执行验证：
      cd $Repo
      npm run web:build
      然后： npm run api:dev  +  npm run web:dev  → 登录 root/123456
      左侧菜单应看到：监控大盘 / 数字孪生 / 指令管理 / ...

回滚：
      把 web\.patch-backup\$stamp 下的文件覆盖回 web\ 对应位置即可
"@ -ForegroundColor Green
}
