# 无人行车库区 · 本地演示系统（http 版）

一个**左侧菜单外壳 + 四个页面**的演示系统，零构建、零依赖（只用 Node 内置模块），断网可跑。

```
digital-twin/
├── index.html            外壳：左侧菜单 + 右侧 iframe 内容区
├── warehouse-3d.html     ① 3D场景（装配总成场景，支持真实 WMS 或零后端内置仿真驱动）
├── db.html               ② 数据库展示（材料/库位/行车/指令 4 张表）
├── twin.html             ③ 数字孪生驾驶舱
├── warehouse-debug.html  ④ 坐标调试（原页面）
├── serve.mjs             零依赖服务器（静态托管 + /api 代理与零后端 WMS 仿真回退 + --lan）
├── start.cmd             Windows 一键启动
├── selfcheck.html        浏览器自检（three/引擎/WebGL/帧缓冲）
├── avoidance-test.mjs    双车避让回归测试及 24 h 仿真
├── smoke-test.mjs        内核冒烟测试（Node，不用浏览器）
├── data/mock-db.js       演示数据：804 库位 + 498 材料 + 2 行车 + 28 指令
├── models/               21 个 glTF + .bin + .dds（54 MB，① 用）
├── vendor/three-0.160.0/ three + GLTFLoader + DRACOLoader + OrbitControls（① 用）
├── draco/                Draco 解码器 wasm（① 用）
├── js/                   ③ 的源码（引擎/孪生/场景/UI/图表/数据源）
└── assets/app.css
```

详细参数、算法及测试结果见 [工程工况与双车避让](../README.md)。

## 一、打开

```powershell
# 方式 1：双击 start.cmd（会自动起服务并打开浏览器）
# 方式 2：命令行
Set-Location digital-twin  # 从仓库根目录运行
node serve.mjs            # 本机  http://127.0.0.1:7788/index.html
node serve.mjs --lan      # 局域网，控制台打印 http://192.168.x.x:7788/index.html
node serve.mjs 8080       # 换端口
# 停止：Ctrl + C
```

> 为什么不能直接双击 `index.html`：① 的模型与 three 是 ES Module + `fetch` 读取，`file://` 会被 CORS 拒绝。
> 想要「双击即开」，用 `..\single\index.html`（单文件版，含数据库和数字孪生驾驶舱）。

## 二、菜单（四个页面）

```
场景   ▣ 3D场景              → ./warehouse-3d.html
       ▤ 数据库展示           → ./db.html
孪生   ◈ 数字孪生驾驶舱        → ./twin.html
调试   ◎ 坐标调试             → ./warehouse-debug.html
```

- 直达参数：`?page=scene` / `?page=db` / `?page=twin` / `?page=debug`
- 顶栏右侧「打开完整后台」→ `http://localhost:19127/`（原 Vue 后台，需后端）
- 3D 场景模型大（54 MB），切到该页时会显示「正在加载 3D 模型（约 54 MiB）…」

## 三、各页面要点

| 页面 | 说明 |
|---|---|
| ① 3D场景 | 21 个 glTF 装配模型；three 0.160 + Draco；后端未启动时自动回退至内置 WMS/PLC 8 步仿真（初始 805 个占位鞍座、双车夹卷、点击卡片聚焦），真实后端启动后自动切换反代 |
| ② 数据库展示 | 6 个统计卡 + 4 张表（材料/库位/行车/指令）+ 搜索 + 分页 + 导出 CSV；数据为**演示数据**（库位/行车为项目配置样本，材料/指令合成），换真数据的改法见 `..\README-2.0.md` §4.4 |
| ③ 数字孪生驾驶舱 | 三维库区 + 实时映射 + 多物理量 + KPI + 参数优化 + 传感器互动 + 时间轴回放；默认内置仿真引擎，点「接入真实后端」或加 `?http=1` 切 WMS 实时 |
| ④ 坐标调试 | 原「坐标调试 · 钢卷鞍座定位」页，代码未改 |

## 四、接真实后端（③ 用）

- 默认：内置仿真引擎（PLC + 8 步状态机），断网可跑；
- 真实：先启动 `mini-wms` 后端（`bin\api.exe` 或 `npm run api:dev`，19126），再点页面「接入真实后端」或访问 `?http=1`；
- 后端地址不是 127.0.0.1:19126 时：`set TWIN_API=http://<ip>:<port>` 后再 `node serve.mjs`。

## 五、自检与测试

```powershell
node avoidance-test.mjs  # 双车 24 h、三车 120 s、接力、回转、倍速与回放
node benchmark.mjs       # 单车预测和告警判定计时
node smoke-test.mjs                                  # 内核冒烟（不需要浏览器）
# 浏览器自检： http://127.0.0.1:7788/selfcheck.html  → 应显示 SELFCHECK_OK
# 无人值守巡检： http://127.0.0.1:7788/index.html?page=twin&diag=1
#   异常会以 [页面诊断] 打印到 serve.mjs 控制台
```

## 六、演示数据

`data/mock-db.js` 为静态演示样本。内置驾驶舱从 `js/twin/scenario.js` 初始化，独立于数据库展示页。当前仓库没有台账生成器。

## 七、常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| 白屏 / 控制台模块加载失败 | 用 `file://` 打开 | 用 `node serve.mjs` |
| 3D 场景一直「正在加载模型」 | 54 MB 首次加载慢 | 等几秒；确认 `/models`、`/vendor`、`/draco` 都 200 |
| 换端口后模型 404 | Draco 用绝对路径 `/draco/` | 从站点根访问（`http://host:端口/`） |
| 页面显示旧内容 | 浏览器缓存 | `Ctrl + F5` |
| 数据库里数据不像真的 | 是演示数据 | 见 README-2.0 §4.4 换真实接口 |
