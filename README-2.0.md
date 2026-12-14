# README 2.0 · 无人行车库区数字孪生体（最终整理版）

> 交付包：`F:\机创赛\`　整理时间：2026-12-14　文档版本：3.0
>
> 当前仿真参数、双车调度和复现测试见 [README.md](README.md)。下文中的外部工程路径与联调记录来自原交付环境。

---

## 0. 三种打开方式（按场景选）

| 方式 | 打开什么 | 怎么开 | 线上依赖 |
|---|---|---|---|
| **A. 单文件（最省事）** | 数据库展示与数字孪生驾驶舱（约 2.15 MB） | 双击 `F:\机创赛\single\index.html` | 无：不用 Node、不用联网 |
| **B. 本地演示系统（功能最全）** | 左侧菜单：**3D场景 / 数据库展示 / 数字孪生驾驶舱 / 坐标调试** | `cd F:\机创赛\digital-twin` → `node serve.mjs`（或双击 `start.cmd`）→ `http://127.0.0.1:7788/index.html` | 需要本地 Node（≥18） |
| **C. 原后台（公司系统形态）** | 原 WMS 全部页面 + 新增「数字孪生」分类，顶栏已无 logo | `web-patch\apply-web.ps1` + `backend\apply-single.ps1` 落到 `mini-wms`，再 `npm run api:dev` + `npm run web:dev` → `http://localhost:19127/`（`root/123456`） | 需要 mini-wms 工程与 Node/Go |

> **当前状态**：`F:\实习\实习\mini-wms` 的**前端补丁已应用**（为了让你现在就能看 C 方式），**后端未落位**（孪生页默认走内置仿真）。
> 想还原干净：见 §13.6。

---

## 1. 交付包结构（`F:\机创赛\`，131 个文件 / 62.25 MB）

```
机创赛/
├── index.html                   ★ Pages 入口页（两张卡片：完整系统 / 单文件版）
├── README.md                    快速入口（3 分钟上手）
├── README-2.0.md                ← 本文件
├── 前端改造清单.md              原后台 8 处改动的逐文件说明（含代码与回滚）
├── 发布与分享.md                局域网 / 打包 / GitHub·Gitee / Pages
├── 同步到GitHub.md              ★ 推到 GitHub + 开 Pages 的逐步命令与排错
├── .gitignore
│
├── single/                         ★ 单文件版（双击即开）
│   ├── index.html               1.39 MB：three.js + 引擎 + 样式全内联，0 处公司印记
│   ├── README.md
│   └── _build/                  重新生成脚本（rolldown 打包 + 内联）
│       ├── build-single.mjs
│       └── entry.js
│
├── digital-twin/                 ★ 本地演示系统（http 版，功能最全）
│   ├── index.html               外壳：左侧菜单 + iframe 内容区
│   ├── warehouse-3d.html        3D场景（你原有的装配场景，95 KB，未改动）
│   ├── db.html                  数据库展示（4 张表，13 KB）
│   ├── twin.html                数字孪生驾驶舱（= 单文件版页面）
│   ├── warehouse-debug.html     坐标调试（原页面）
│   ├── serve.mjs                零依赖服务器（静态 + /api 反向代理 + --lan）
│   ├── start.cmd                Windows 一键启动
│   ├── selfcheck.html           浏览器自检（three/引擎/WebGL/帧缓冲）
│   ├── smoke-test.mjs           内核冒烟测试（Node，不需要浏览器）
│   ├── data/mock-db.js          演示数据（245 KB：804 库位 + 498 材料 + 2 行车 + 28 指令）
│   ├── models/                  21 个 glTF + .bin + .dds（53.94 MB）
│   ├── vendor/three-0.160.0/    three + GLTFLoader + DRACOLoader + OrbitControls（1.39 MB）
│   ├── draco/                   Draco 解码器 wasm（0.73 MB）
│   ├── js/                      孪生页源码（引擎/孪生/场景/UI/图表/数据源，2.12 MB）
│   ├── assets/app.css
│   └── _build/gen-mock-db.mjs   演示数据生成脚本
│
├── backend/                      ★ 后端孪生网关（Go）
│   ├── twin-single/twin.go      单文件版，约 1 150 行（推荐）
│   ├── apply-single.ps1         一键落位：1 文件 + 2 行注册 + 编译验证
│   ├── twin/                    模块化版（core + 5 个路由包 + tasks，符合项目分包规范）
│   └── apply.ps1                模块化版落位（6 行 import + 5 行路由 + 2 行启动）
│
└── web-patch/                    ★ 原后台改造补丁（结构与 mini-wms/web 对齐）
    ├── apply-web.ps1            一键应用，自动备份到 web\.patch-backup\<时间戳>
    ├── index.html               title → 无人行车库区
    ├── src/stores/app.ts        appName → 无人行车库区
    ├── src/layout/index.vue     顶栏 logo 整块删除，只留菜单
    ├── src/router/index.ts      +1 条路由 wms/twin
    ├── src/views/wms/side-menu.vue   +1 个菜单项「数字孪生」
    ├── src/views/wms/twin/index.vue  iframe 挂载 /twin/index.html
    └── public/twin/**           孪生页面（含本地 three.js）
```

---

## 2. 本地演示系统（方式 B）

### 2.1 启动 / 停止 / 局域网

```powershell
cd F:\机创赛\digital-twin
node serve.mjs              # 本机： http://127.0.0.1:7788/index.html
node serve.mjs --lan        # 局域网：控制台会打印 http://192.168.x.x:7788/index.html，发给朋友/手机
node serve.mjs 8080         # 换端口
# 停止：Ctrl + C
```

- 零依赖：只用 Node 内置模块（http/fs/os/path），无需 `npm install`；
- `serve.mjs` 还做三件事：`/api/*` 反向代理到后端（默认 `127.0.0.1:19126`）、SSE 不缓冲、`/__diag` 与 `/__selfcheck` 回执打印到控制台；
- 自检：`http://127.0.0.1:7788/selfcheck.html`（会显示 `ok=1`、draw call、非背景像素占比）。

### 2.2 外壳与菜单（最终形态）

```
场景   ▣ 3D场景              → ./warehouse-3d.html
       ▤ 数据库展示           → ./db.html
孪生   ◈ 数字孪生驾驶舱        → ./twin.html
调试   ◎ 坐标调试             → ./warehouse-debug.html
```

- 已按需求**删除**：轨道调试器（`assembler.html`）、左右对照（`compare.html`）；
- 顶栏右侧「打开完整后台」→ `http://localhost:19127/`（方式 C，需后端）；
- 支持直达：`/index.html?page=db`、`?page=twin`、`?page=debug`、`?page=scene`；
- 外壳实现：左侧菜单 + 右侧 `iframe`（切换不刷新页面；3D 场景因模型大，切换时会重新加载，已加「正在加载 3D 模型（约 60 MB）…」提示）。

---

## 3. 页面一：3D场景（`warehouse-3d.html`）

- 来源：**你原来那一页**（后台里叫「可能的草稿」），95 KB，**代码一字未改**；
- 依赖：`three@0.160` + `GLTFLoader` + `DRACOLoader` + `OrbitControls`（全部在 `vendor/three-0.160.0/`），Draco 解码器在 `draco/`（页面里硬编码 `setDecoderPath('/draco/')`，所以必须从站点根目录访问）；
- 模型：**21 个 glTF**，合计 53.94 MB（最大的 `truck/truck.bin` 20.6 MB、`orbit_top/data.bin` 12.9 MB）；
- 为什么不能放进单文件：ES Module + `fetch` 读模型受 `file://` CORS 限制，必须 http。所以「双击即开」的单文件版里不含这页，这页放在方式 B（7788）。

模型分组（页面左侧可点选/调位置）：

| 分组 | 数量 | 示例 |
|---|---|---|
| 轨道/端头 | 3 | `orbit_end` ×2、`orbit_top` |
| 机组 | 6 | `unit_type1~4` + 两个复制型 |
| 鞍座 | 3 | `handover_saddle_type1~3` |
| 钢卷 | 1 | `coil` |
| 运输（RGV/台车/卡车） | 5 | `rgv_stroller_s/l`、`rgv_type2/4`、`transfer_trolley`、`truck` |
| 吊具 | 3 | `clamp_top`、`hook`、`vehicle*` |

---

## 4. 页面二：数据库展示（`db.html`）

### 4.1 功能

- 顶部 **6 个统计卡**：库位总数 804 / 占用 498 / 在库材料 / 行车 2 / 执行中指令 / 平均节拍；
- **4 张表**（标签切换）：材料、库位、行车、指令；
- **搜索**（全字段模糊）、**分页**（15 条/页）、**导出 CSV**（带 BOM，Excel 直接打开）；
- 右上角标注 **「演示数据（虚拟）」**，鼠标悬停显示库区真实范围（X 18 700~493 700 mm、Y 209 000~244 000 mm）。

### 4.2 四张表的字段

| 表 | 字段 |
|---|---|
| 材料（498 条） | 材料号、钢种、规格 宽×长×厚、重量(t)、合同号、去向、状态、所在库位、入库时间 |
| 库位（804 条） | 库位号、跨、行、列、分类、层、状态、材料号、坐标 X/Y/Z |
| 行车（2 条） | 行车号、跨、顺序、安全距离、初始 X/Y、状态、当前指令、利用率、今日完成 |
| 指令（28 条） | 指令ID、类型、材料号、起始库位、目标库位、行车、状态、优先级、创建时间、耗时 |

### 4.3 数据从哪来（重要）

- **虚拟数据**：你没有真实库，所以材料与指令是**合成**的；
- **但几何/编号是真的**：库位 804 条、坐标、跨范围、行车编号与安全距离直接取自 `mini-wms\warehouse.json` 与 `slots.json`；
- 占用率 62%（498/804），材料重量 20~23 t、钢种 8 种、合同号/去向随机；
- 数据生成脚本：`digital-twin\_build\gen-mock-db.mjs`，重新生成：

```powershell
cd F:\机创赛\digital-twin\_build
node gen-mock-db.mjs "F:\实习\实习\mini-wms" "..\data\mock-db.js"
```

### 4.4 以后换成真实数据库（3 步）

页面数据入口只有一个全局变量（`db.html` 底部脚本开头）：

```js
const DB = window.MOCK_DB ?? { materials:[], slots:[], cranes:[], orders:[], meta:{} };
```

改为异步拉接口即可，**表格渲染代码不用动**：

| 页面表 | 对应后端接口（方式 C 里已存在） |
|---|---|
| 材料 | `POST /api/v1/wms/material/list_materials` |
| 库位 | `POST /api/v1/wms/location/list_locations` |
| 行车 | `POST /api/v1/wms/crane/list_cranes` + `list_crane_statuses` |
| 指令 | `POST /api/v1/wms/order/list_orders` |

```js
// 例：改成一个 boot() 异步初始化
async function loadFromApi() {
  const post = (url, body = {}) =>
    fetch(url, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(r => r.json());
  const [materials, slots, cranes, orders] = await Promise.all([
    post('/api/v1/wms/material/list_materials'),
    post('/api/v1/wms/location/list_locations'),
    post('/api/v1/wms/crane/list_cranes'),
    post('/api/v1/wms/order/list_orders'),
  ]);
  window.MOCK_DB = { materials, slots, cranes, orders, meta: { bayName: '1跨' } };
  location.reload(); // 或把 render 拆成可重入函数
}
```

> 若用方式 B（7788），`serve.mjs` 已把 `/api/*` 代理到 19126，所以上面这段**不用改端口**；只需先登录一次拿到 Cookie（页面里可加登录框或复用已有登录态）。

---

## 5. 页面三：数字孪生驾驶舱（`twin.html` ＝ `single\index.html`）

### 5.1 六块面板

| 面板 | 内容 |
|---|---|
| 三维库区（左） | 库位（InstancedMesh，804 个也不卡）、材料块、机组、料口、两台行车；门架只沿 X 走 |
| 实时映射 | 每车 X/Y/Z、夹钳开度、8 步吊运态、当前指令、振动/温度/健康条 |
| 多物理量耦合 | 振动、温度、电流、功率、载荷、起升、健康度、偏载 + 双序列曲线（振动 + 模型残差） |
| 运行 KPI | 搬运次数、平均节拍、吞吐 t/h、利用率、吨钢能耗、在库库存 + 曲线 |
| 设计迭代优化 | 6 个参数滑块（X/Y/Z 速度、安全起升、夹钳开合、避让距离）→ 实时预测节拍/能耗/吞吐 → 「采纳参数并下发」 |
| 传感器互动 | 观测设备选择、轴承磨损注入（0~100%）、冲击振动、偏载、链路丢包 |
| 时间轴 | 运行数据回放（最近约 3 分钟 1800 帧）、导出 CSV |

### 5.2 数据源切换

- 默认：**内置仿真引擎**（PLC + CCS 的等价物：8 步状态机、5 轴速度、避让），断网可跑；
- 真实后端：点右上角「接入真实后端」或地址加 `?http=1` → 自动登录、拉 `/api/v1/wms/twin/warehouse`、建 SSE（20 Hz）；失败自动降级轮询，再失败回退内置引擎。

### 5.3 时间尺度

1× / 8× / 32× / 128×。加速时物理量（温度/能耗）按帧内 `dtSim` 积分，**倍速只改时间流速、不改物理规律**。

### 5.4 设计迭代优化闭环

```
调参 → 解析模型预测（节拍 = 空钩与重钩各取 max(Δx/vx, Δy/vy) 再相加 + (4*(lift-pickupZ)+Δz)/vz + 夹钳开合 + 驻留 + 固定开销）
     → 显示 Δ% 与电费/碳排 → 采纳 → 写回物理侧参数 → 观察实际节拍变化
```

### 5.5 传感器阈值（ISO 10816 参照）

| 量 | 预警 | 超限 | 处理 |
|---|---|---|---|
| 振动 | > 4.5 mm/s | > 6.5 mm/s | 建议降速 |
| 温度 | > 75 ℃ | > 82 ℃ | 检查电机 |
| 健康度 | < 80 % | < 60 % | 安排检修 |
| 偏载 | > 4° | — | 检查夹钳同步 |

### 5.6 三维运动学（容易做错的一点）

| 部件 | 运动轴 | 约束 |
|---|---|---|
| 大车 / 门架 | **只有 X** | 沿跨长行走，横向位置恒为 0（始终骑在两侧轨道上） |
| 小车 | Y | 沿跨宽横移，挂在主梁上 |
| 吊具 / 夹钳 | Z | 升降，横向随小车 |
| 钢丝绳 | — | 从小车四角垂到吊具四角 |

> 早期实现把 `crane.y` 作用到了整个门架上，导致"行车跟着吊钩横移"的错觉，已修正。

---

## 6. 页面四：坐标调试（`warehouse-debug.html`）

你原有的「坐标调试 · 钢卷鞍座定位」页（9.9 KB），代码未改，保留在菜单最后一项，用于核对模型摆放坐标。

---

## 7. 单文件版（`single\index.html`）

- **1.39 MB 单文件**：three.js（r185）+ 场景 + 引擎 + 孪生模型 + UI + 样式全部内联；
- 双击即开（`file://`），不需要 Node、不需要网络、不含任何公司信息（`宝信 / Baosight / baosteel` 命中 0）；
- 内容 = 数字孪生驾驶舱（**不含** 3D场景那一页的 54 MB 模型，原因见 §3）；
- 重新生成：

```powershell
cd F:\机创赛\single\_build
node build-single.mjs ..\..\digital-twin ..\index.html
```

  脚本做四件事：rolldown 打包 ESM（`three` 别名指向 `digital-twin/js/vendor/three.module.js`）→ 内联 CSS/JS → 删除 importmap/module 引用 → 自检（关键符号存在、无公司印记）。

---

## 8. 后端孪生网关（`backend/`）

### 8.1 单文件版结构（`twin-single/twin.go`，约 1 150 行）

| 区段 | 内容 |
|---|---|
| 一、注册 | `Register(r)`：注册 5 条路由（统一 `middleware.GetCurrentUser()`）+ 启动采样协程 |
| 二、数据契约 | 库区/遥测帧/传感器/告警/链路等 DTO，字段与前端一一对应 |
| 三、物理模型 | `measure()`：速度→功率→电流、振动、一阶惯性温升、能耗积分、健康度 |
| 四、运行时 | 200 ms 采样协程、事件队列、告警去重、链路质量、帧序号与 `dtSim` |
| 五、库区几何 | `Warehouse()`：跨/库位/行车/机组/料口（只读业务表） |
| 六、遥测帧 | `Snapshot()`：PLC 标签 + 材料 + 指令 + KPI + 物理量 + 告警 + 事件 |
| 七、传感接入 | `IngestReadings()`：滑窗（均值/极值/P95/标准差/新鲜度） |
| 八、优化预测 | `Preview()`：参数化预测节拍/能耗/电费/碳排/吞吐 + 模型相对实测的偏差 |
| 九、HTTP | 5 个 handler（含 SSE 流式推送） |
| 十、工具 | 选跨、KPI、解析、取整、指针解引用等 |

### 8.2 五个接口（实测样例）

| 接口 | 方法 | 说明 | 实测 |
|---|---|---|---|
| `/api/v1/wms/twin/warehouse` | POST | 库区几何 | 804 库位 / 2 行车 / 5 机组 / 18 料口 |
| `/api/v1/wms/twin/snapshot` | POST | 单帧遥测 | `seq` 递增、`dtSim≈0.05`、物理量齐全 |
| `/api/v1/wms/twin/stream` | **GET**（SSE） | 实时推送 | 4 秒 79 帧 ≈ 20 Hz，179 KB |
| `/api/v1/wms/twin/sensor_ingest` | POST | 传感器上报 | 滑窗 avg 4.95 / p95 5.1 |
| `/api/v1/wms/twin/optimize_preview` | POST | 优化预测 | 节拍 原版历史记录，当前参数见 README.md |

> SSE 是本项目唯一的 GET 业务接口（EventSource 无法带自定义头，只能靠同源 Cookie 鉴权），已在代码注释与本文标注。

### 8.3 与既有系统的边界

- **只读**：只读业务表与 PLC 内存标签，**不写任何业务表、不建表、不改既有接口**；
- 采样协程单实例（`sync.Once`），`events` 为单消费语义（一次推送后清空；多端需求见 §13）；
- 不依赖 Redis：`integration` 未配置时自动 noop，不影响孪生。

### 8.4 落位

```powershell
cd F:\机创赛\backend
powershell -ExecutionPolicy Bypass -File .\apply-single.ps1 -Repo "F:\实习\实习\mini-wms"
```

脚本：备份 `routes.go` → 拷 `twin.go` → 插 1 行 import + 1 行 `twin.Register(r)` → `gofmt` → `go build`。幂等，可重复执行。
（模块化版用 `apply.ps1`，落位点变成 6 行 import + 5 行路由 + 2 行启动，效果一致。）

---

## 9. 原后台改造（`web-patch/`）

### 9.1 共 8 处改动

| # | 类型 | 文件 | 内容 |
|---|---|---|---|
| 1 | 去品牌 | `web/index.html` | `<title>` → 无人行车库区 |
| 2 | 去品牌 | `web/src/stores/app.ts` | `appName` → 无人行车库区（浏览器标题后缀） |
| 3 | 去品牌 | `web/src/layout/index.vue` | **顶栏 logo 整块删除**（原宝信图片 + 名称），只留菜单 |
| 4 | 去品牌 | `web/public/` | 删除 `baosight-white.png`、`baosight-blue.png` |
| 5 | 加分类 | `web/public/twin/**` | 孪生页面（含本地 three.js） |
| 6 | 加分类 | `web/src/views/wms/twin/index.vue` | 20 行 iframe 壳 |
| 7 | 加分类 | `web/src/router/index.ts` | +1 条路由 `path: 'twin'` |
| 8 | 加分类 | `web/src/views/wms/side-menu.vue` | +1 菜单项「数字孪生」 |

改完后菜单：**监控大盘 / 数字孪生 / 指令管理 / 实绩查询 / 效率统计 / 库位管理 / 行车管理 / 材料管理 / 跨管理 / 3D 展示 / 可能的草稿**（原有 10 项一个不少）。

### 9.2 应用与回滚

```powershell
cd F:\机创赛\web-patch
powershell -ExecutionPolicy Bypass -File .\apply-web.ps1 -Repo "F:\实习\实习\mini-wms"
# 备份在 web\.patch-backup\<时间戳>\ ，覆盖回去即回滚
```

---

## 10. 验证记录（全部实测）

| 项目 | 方法 | 结果 |
|---|---|---|
| 前端构建 | `npm run web:build` | ✅ 通过，产出 `twin-*.js` 分包 |
| 品牌清理 | 构建产物 grep `宝信\|baosight` | ✅ **0 处** |
| 浏览器标题 | `dist/index.html` | ✅ 无人行车库区 |
| 后端编译 | `go build -o bin/api.exe cmd/api/main.go` | ✅ 通过 |
| 库区接口 | `POST /twin/warehouse` | ✅ 804/2/5/18 |
| 遥测帧 | `POST /twin/snapshot` | ✅ 传感器 2 路、材料 3 条、KPI 正常 |
| SSE 推送 | `curl -N /twin/stream` 4 s | ✅ 79 帧 ≈ 20 Hz |
| 优化预测 | `POST /twin/optimize_preview` | ✅ 原版历史记录，当前参数见 README.md |
| 传感器上报 | `POST /twin/sensor_ingest` | ✅ avg 4.95 / p95 5.1 |
| 孪生页自检 | `digital-twin/selfcheck.html` | ✅ `ok=1`、110 draw call、非背景像素 74.9% |
| 单文件页 | headless Chromium 截图 + 像素分析 | ✅ 渲染正常（1.39 MB，无外链） |
| 3D场景页 | 7788 逐资源请求 | ✅ html/gltf/vendor/draco 全 200，截图模型填满视口 |
| 数据库展示 | 7788 截图 + 像素分析 | ✅ 6 卡 + 表头 + 多行数据可见 |
| 菜单 | `?page=db / twin / debug / scene` | ✅ 全部 200；`/assembler.html`、`/compare.html` 已删（404） |

---

## 11. 演示脚本（8 分钟，按方式 B）

1. **0:00** 打开 `7788/index.html` → 左侧菜单「3D场景」，展示你搭的装配场景（21 个 glTF）；
2. **1:30** 切「数据库展示」：4 张表、搜索、分页、导出 CSV；说明「库位/行车是真实配置，材料指令是演示数据」；
3. **3:00** 切「数字孪生驾驶舱」：三维库区 + 实时映射，说明门架只走 X、小车横移、吊钩升降；
4. **4:00** 多物理量耦合：振动/温度/电流/功率同源，指出「运动→功率→电流→温升→振动」链条；
5. **5:00** 倍速 1×→32×：节拍不变、时间流速变（`dtSim` 积分保证物理量一致）；
6. **6:00** 传感器互动：磨损拉到 60% → 振动越限 → 告警 → 健康度下降 → 建议降速；
7. **7:00** 设计迭代：X 速度 1200→1400 → 预测节拍/能耗下降 → 采纳下发；
8. **7:40** 收尾：时间轴回放 + 导出 CSV（说明「运行数据 → 回归标定 → 迭代改进」闭环）。

如需展示「公司系统形态」，最后点顶栏「打开完整后台」（需 `api:dev` + `web:dev`）。

---

## 12. 赛题评分点对照

| 赛题要求 | 落点 | 证据 |
|---|---|---|
| 多维度 | 设备 / 库区 / 工艺 / 能耗 / 运维 | 孪生页 6 个面板 + 数据库 4 表 |
| 多时空尺度 | 毫秒（PLC 位姿）→ 秒（节拍）→ 班次（利用率）→ 日（吞吐/能耗） | 倍速切换 + KPI + CSV 导出 |
| 多学科交叉 | 机械运动学、离散事件控制、物流调度、电气、热、振动、通信 | 8 步态 + 5 轴速度 + 功率/温升/振动模型 |
| 多物理量耦合 | 速度→功率→电流→温升→振动→能耗→健康度 | §5.5 阈值表 + 公式 |
| 精准仿真与映射 | 8 步吊运状态机和夹钳桥机参考速度；在线残差自检 | 顶栏「孪生残差」、`modelErrorPct` |
| 连接与集成协同 | SSE 20 Hz + 指令/参数下发；可接真实 PLC 标签 | `/twin/stream`、参数下发事件 |
| 传感器感知互动 | 内置传感模型演示 + `sensor_ingest` 接真实传感器 | 磨损/冲击/偏载/丢包注入 + 告警 |
| 数据驱动迭代 | 参数化预测 → 下发 → 实绩验证 → CSV 回归 | 优化面板 + 导出 |
| 技术经济性能 | 节拍、吞吐、吨钢能耗、电费、碳排 | KPI + 预测（0.68 元/kWh、0.5703 kgCO₂/kWh） |

---

## 13. 已知限制与后续

**13.1 单文件版不含 3D场景（54 MB 模型）**
方案：模型 + three + draco 打包 → gzip → base64 内嵌（预估 12~16 MB）→ 页面用 `DecompressionStream` 解压建虚拟文件系统 → 拦截 `fetch` 映射相对路径。需要时再做，约 20~30 分钟。

**13.2 数据库展示是虚拟数据**
接真实库见 §4.4（3 步、接口已存在）。

**13.3 `events` 单消费语义**
SSE 多客户端同时连接时，事件会被瓜分。多端需求改成按 `ts` 增量拉取（加 `since` 参数）。

**13.4 60 MB 模型对 Git 不友好**
建议：GitHub 用 LFS，或在 `.gitignore` 里排除 `digital-twin/models/`、`vendor/`、`draco/`，需要时从 `mini-wms\web\public\` 复制（源目录保留）。

**13.5 `dist` 与 `bin` 需重建**
改了前端源码要 `npm run web:build`；改了后端要 `go build -o bin/api.exe cmd/api/main.go`。

**13.6 实习项目当前状态与还原**

当前：`web` 前端补丁**已应用**（为让方式 C 能看），后端**未落位**。还原成原始状态：

```powershell
cd F:\实习\实习\mini-wms
git checkout -- web/index.html web/src/stores/app.ts web/src/layout/index.vue `
                web/src/router/index.ts web/src/views/wms/side-menu.vue `
                web/public/baosight-white.png web/public/baosight-blue.png
Remove-Item -Recurse -Force web/public/twin, web/src/views/wms/twin
npm run web:build     # 重建 dist
```

> 你原本就有的 3 个 `web/public/*.html` 改动与 `web/public/vendor/` 我没有动。

---

## 14. 附录

### A. 8 步吊运状态机（与 `docs/wms-business-rules.md` 一致）

| 步骤 | 含义 | 目标 |
|---|---|---|
| 0 | 空钩到起吊位 | (from.X, from.Y, from.Z+5000) |
| 1 | 空钩下降 | from.Z+300 |
| 2 | 夹紧 | 开度→1250 mm（驻留 2 s） |
| 3 | 重钩上升 | from.Z+5000，`loaded=true` |
| 4 | 重钩到落位 | (to.X, to.Y, to.Z+5000) |
| 5 | 重钩下降 | to.Z+300 |
| 6 | 松开 | 开度→1650 mm（驻留 1.5 s），材料落位 |
| 7 | 空钩起升 | to.Z+5000，指令完成 |

仿真默认速度 X 1200 / Y 600 / Z 150 mm/s，夹钳开合 100 mm/s。最小中心距 20 m，按作业区预约和动态制动距离执行双车避让。

### B. 常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| 页面白屏 / 控制台报模块加载失败 | 用 `file://` 打开了需要 http 的页面 | 3D场景/数据库/孪生都走 `node serve.mjs`；只有 `single\index.html` 可双击 |
| 3D场景一直「正在加载模型」 | 60 MB 模型首次加载慢 | 等几秒；确认 `/models`、`/vendor`、`/draco` 均 200 |
| 换端口后 3D 场景模型 404 | 页面里 Draco 用绝对路径 `/draco/` | 保持从站点根目录访问（`http://host:端口/`） |
| 「接入真实后端」失败 | 后端没跑或端口不同 | 先 `bin\api.exe`；后端地址不同用 `set TWIN_API=...` 再 `node serve.mjs` |
| 改了前端没生效 | 浏览器缓存 | `Ctrl + F5` |
| 菜单里少了页面 | 菜单与 `PAGES` 映射需同步改 | 见 `digital-twin/index.html` 的 `PAGES` 与 `aside` 两处 |

### C. 文件速查（改哪里）

| 想改什么 | 改哪个文件 |
|---|---|
| 孪生页样式/布局 | `digital-twin/assets/app.css`、`js/ui/ui.js` |
| 三维场景（颜色/相机/运动学） | `digital-twin/js/twin/scene.js` |
| 物理仿真（8 步态/速度/避让） | `digital-twin/js/twin/engine.js` |
| 多物理量公式/阈值 | `digital-twin/js/twin/physics.js`（后端对应 `backend/twin-single/twin.go` 的三区段） |
| 演示数据（材料/指令） | `digital-twin/_build/gen-mock-db.mjs` → `data/mock-db.js` |
| 数据库表字段/列 | `digital-twin/db.html` 里的 `COLUMNS` |
| 菜单/页面列表 | `digital-twin/index.html` 的 `aside` + `PAGES` |
| 单文件产物 | `single\_build\build-single.mjs` |
| 后端接口/模型 | `backend\twin-single\twin.go` |
| 原后台改造 | `web-patch\**`（详见 `前端改造清单.md`） |

---

*本文与代码同步：`机创赛/digital-twin/`、`机创赛/single/`、`机创赛/backend/`、`机创赛/web-patch/`*
