# 机创赛 · 无人行车数字孪生体（参赛交付包）

## 查看双车避让

双击 [single/index.html](single/index.html)，选择左侧 **数字孪生驾驶舱**。将倍速切到 **32× 或 128×**，在右侧「实时映射」查看两车中心距、动态阈值和累计避让次数。行车卡片会显示「空车退让」「防撞减速」或「停车等待」。事件列表会记录邻车释放作业区和恢复运行的过程。

如需运行源码，在仓库根目录使用 Node.js 22 执行下列命令，再访问 [驾驶舱](http://127.0.0.1:7788/twin.html) 或 [数据库展示](http://127.0.0.1:7788/db.html)。

```powershell
node digital-twin/serve.mjs
```

驾驶舱的内置仿真使用 180 m × 30 m 的示意库区，含 56 个库位和 28 块初始板坯。数据库页展示原库区静态样本，含 804 个库位、498 条材料记录和 28 条指令。两个页面各自维护数据。接入 WMS 后，驾驶舱读取接口提供的实际位置和设备遥测。双车调度与参数采纳仅作用于内置仿真。

## 工程工况与数据口径

速度参考 35 t 级板坯夹钳桥机样本中第二种布置的工作范围。示意库区沿用项目尺寸，速度取范围内的整值。电源按三相 380 V、50 Hz 估算。[DGCRANE 夹钳桥式起重机参数表](https://www.dgcrane.com/zh/35-65t-clamp-overhead-crane/)

| 参数 | 默认值 | 说明 |
|---|---:|---|
| 大车 X / 小车 Y / 起升 Z | 1200 / 600 / 150 mm/s | 72 / 36 / 9 m/min |
| 夹钳开合速度 | 100 mm/s | 夹紧 1250 mm，松开 1650 mm，到位后分别驻留 2 s、1.5 s |
| 吊具高度 | 5000 / 300 mm | 运行高度和贴料高度，到位容差 10 mm |
| 最小中心距 | 20 m | 沿用库区配置，界面可调 15～30 m |
| 大车加减速度 / 反应时间 | 0.30 m/s² / 0.5 s | 仿真假设，按真实机组制动试验标定 |
| 轨道端部预留 / 空车退让余量 | 5.5 m / 1 m | 车中心活动范围为 5.5～174.5 m |
| 来单间隔 | 90 s | 最多积压 4 条待执行指令，按库存比例调节入库概率 |
| 吊具质量 / 起升效率 | 5 t / 85% | 上升功率按总质量 × 重力加速度 × 速度 ÷ 效率估算，下降忽略能量回馈 |
| 待机功率 / 功率因数 | 3 kW / 0.85 | 水平阻力按 12 kN 加每吨载荷 0.25 kN 估算 |
| 环境温度 / 热时间常数 | 32 ℃ / 600 s | 温度、振动、磨损和网络质量均为演示模型 |

板坯理论质量按长 × 宽 × 厚 × 7850 kg/m³ 计算，尺寸先换算为米，结果取整到千克。默认板坯 8500 × 1250 × 220 mm，重 **18 349 kg**。数据库页的 230 和 240 mm 厚板坯分别重 19 183 和 20 018 kg。[钢材密度资料，第 3 页](https://steelconstruction.info/upload/Wiki-Files/6/64/Bauforumstahl_EPD_2018.pdf#page=3)

吞吐量按已完成搬运的累计吨数除以仿真小时数计算，包含倒垛。吨钢能耗按两车累计用电量除以累计搬运吨数计算。单车节拍预测将空钩、重钩水平行程分别按 X/Y 并行取较长时间，再加四段升降、夹钳动作、驻留和 3.2 s 固定开销。缺少空钩样本时按等程空返估计。预测值不含双车等待时间。数据库已完成指令采用同一估算方法，进出口距跨端各取 6 m。

## 同跨多车避让与盲区接力

1. **作业区预约与盲区自动接力**。调度器按优先级和指令顺序选单，支持同跨任意台数行车按序分区，从可到达取放点的空车中选择离取料点较近的一台。两个作业区能保持最小中心距时允许并行；区间冲突的任务排队，空车沿轨道向外退让。对于落入端部盲区（单车无法直达下料口）的库存板坯，调度器会自动生成**接力中转倒垛**指令移入中间交接重叠区；完全超出可达范围的跨端单则提示需要中转。
2. **运行中动态限速与动能余量保护**。每个仿真步最长 0.2 s，反向起步先按额定减速度平滑降速至零再反向加速。相向或追车时，优先保留运动中行车已承诺的最小动能制动距离 `v²/(2a)`，剩余余量再由相向两车均分；朝邻车运动的速度上限满足 `v × (反应时间 + 步长) + v² / (2a) ≤ 可用余量`，余量不足时平滑减速至停车等待，间距恢复后重新起步。

面板的动态阈值等于最小中心距加两车朝向对方的反应距离与制动距离。两车以 1.2 m/s 相向时为 26 m。每台车从正常运行进入避让状态计一次。增大最小中心距时，若当前车位或已排任务无法满足新值，整批参数会被拒绝。

[运动与调度代码](digital-twin/js/twin/engine.js) · [库区和板坯](digital-twin/js/twin/scenario.js) · [功率与节拍模型](digital-twin/js/twin/physics.js)

### 复现测试与单文件重打包

```powershell
node digital-twin/smoke-test.mjs
node digital-twin/avoidance-test.mjs
node single/_build/build-single-app.mjs   # 零依赖一键重新生成 single/index.html（无需外部 rolldown）
```

测试覆盖相向制动、追车、前车驻停、恢复运行、反向平滑减速、三车同跨避让、冲突任务串行、独立区域并行、调参冲突、残差异常检测与在线标定收敛、偏载超限告警及回放快照隔离。固定种子下，默认工况连续仿真 24 h，逐步检查 432 000 次，完成 **495 次**搬运，记录 **75 次**避让，最小中心距 **21.00 m（20 999.00 mm）**。该结果仅适用于上述仿真工况。现场应用需按设备外廓、制动实测和控制延时独立校核。

## 近期优化与修复记录（`dev-lzh`）

- **孪生残差异常检测与在线标定闭环**：`predictSensors` 改为基于标称/最近标定基准预测；注入轴承磨损或冲击振动后实测与预测分离、残差显著升高并触发未标定退化告警，点击传感器面板新增的 **「在线标定」** 即可将当前退化水平同步至预测基准使残差收敛；将磨损拉回 `0%` 可一键清除注入故障。
- **传感器互动与交互修复**：分离偏载偏置 `tiltBias` 与磨损，激活 `> 4°` 偏载超限告警；修复切换观测设备或冲击注入后磨损滑块不同步问题；补齐点击右侧行车卡片三维视角自动聚焦功能；消除采纳参数时的重复事件日志。
- **时间轴无损回放与仿真时钟导出**：录制帧附带传感器与 KPI 快照，回放只读历史快照、冻结录制窗口，彻底解决回放期间篡改 `lastSeq` 引发的「遥测帧不连续」刷屏与实时图表污染问题；导出 CSV 新增 `simTimeSec` 与 `residualPct` 列，事件列表在高倍速下显示仿真时钟 `HH:MM:SS`。
- **运动学、三维对齐与菜单保活**：修正反向瞬时急停与邻车起步抢占制动空间问题，新增端部盲区库存自动接力中转倒垛并泛化支持同跨多车；调整三维库位鞍座垫块（`80 mm`）与板坯悬挂基准，消除地面穿模与起吊高度跳变；演示外壳（含单文件版）改为多 `iframe` 保活切换，切页不丢仿真进度、不重复加载 60 MB glTF 模型。
- **前后端联调与 Go 网关修复**：修复 `HttpSource` SSE 断线未关流导致的「SSE + 轮询」双倍推帧，以及从真实后端切回内置仿真时三维库区未还原的问题；修复 Go 后端（`twin.go` / `twin/core`）传感器滑窗 `Latest` 误取排序后最大值的问题，将 `sensor_ingest` 10 秒内上报值实时融合进遥测帧，并为每个 SSE 连接分配独立 `StreamCursor`（解决多标签页并发打开时帧序号跳号误报丢包与事件互抢问题）。
- **零依赖单文件构建**：`single/_build/build-single.mjs` 新增内置零依赖 ESM 打包器（含 `node:vm` 语法校验），在本机无外部 `mini-wms / rolldown` 环境下也可直接执行 `node single/_build/build-single-app.mjs` 一键重打包。
- **3D 装配场景与坐标调试完整资源恢复**：合并 `main` 分支补传的 23 个 glTF 装配模型文件（`transfer_trolley`、`truck`、`unit_type1~4`、`vehicle` / `vehicle_small`）并从仓库根目录规范归位至 `digital-twin/models/`（同时清理根目录重复上传副本）；补齐官方 `three@0.160.0`（含 `GLTFLoader`、`DRACOLoader`、`OrbitControls`、`BufferGeometryUtils`）与 `draco/` 解码器（共 9 个运行库文件），使 `warehouse-3d.html`（`844/844` 模型加载）与 `warehouse-debug.html` 完整恢复渲染。
- **3D 装配场景零后端 HTTP 502 修复与双车实时吊运联动**：`digital-twin/serve.mjs` 新增对 `19126` 后端端口的非阻塞健康探测与内置 WMS/PLC 8 步仿真网关回退（`list_crane_statuses` / `list_locations` / `list_bays`，真实 `mini-wms` 启动后自动透明切换反代），`warehouse-3d.html` 同步增加客户端离线仿真兜底、点击右侧行车卡片三维跟车聚焦、修正轨道左端头基准原点（避免接入跨尺寸数据后 839 m 轨道整体右移脱跨）并清理无效贴图 404 请求，实现断网/无后端下 `1-1`、`1-2` 双行车在 804 库位上的实时夹卷吊运与防撞避让。

## 一、接入外部 mini-wms 工程

下列命令中的盘符和目录为原工程示例。

```powershell
# 1) 前端：去掉「宝信软件」4 处 + 新增「数字孪生」分类（路由/菜单/页面/静态资源）
cd F:\机创赛\web-patch
powershell -ExecutionPolicy Bypass -File .\apply-web.ps1 -Repo "F:\实习\实习\mini-wms"

# 2) 后端：单文件孪生网关 + 2 行注册（1 行 import + 1 行 twin.Register）
cd F:\机创赛\backend
powershell -ExecutionPolicy Bypass -File .\apply-single.ps1 -Repo "F:\实习\实习\mini-wms"
```

然后：

```powershell
cd F:\实习\实习\mini-wms
npm run web:build     # 验证前端（构建产物中「宝信/baosight」为 0 处）
npm run api:dev       # 终端1：后端 19126
npm run web:dev       # 终端2：前端 19127，登录 root/123456
```

登录后左侧菜单：**监控大盘 / 数字孪生 / 指令管理 / 实绩查询 / 效率统计 / 库位管理 / 行车管理 / 材料管理 / 跨管理 / 3D 展示 / 可能的草稿**
——原有分类一个不少，只多了「数字孪生」。

## 二、不装后台也能单独演示（断网可用）

```powershell
cd F:\机创赛\digital-twin
node serve.mjs            # 本机： http://127.0.0.1:7788/index.html
node serve.mjs --lan      # 局域网：把打印出的 http://192.168.x.x:7788/index.html 发给朋友
```

## 三、目录结构

```
warehouse/
├── single/index.html       ← 离线数据库与双车仿真
├── README.md               ← 本文件
├── README-2.0.md           ← 改造指南：要不要大改、接口契约、建模公式、L0~L3 路线、答辩脚本、评分点对照
├── 前端改造清单.md         ← 8 处改动逐文件说明（去品牌 4 + 加分类 4），带代码与回滚
├── 发布与分享.md           ← 局域网 / 打包 / 发 GitHub·Gitee / Pages
├── web-patch/              ← 前端补丁快照（结构与 mini-wms\web 对齐）
│   ├── apply-web.ps1       ← 一键应用（自动备份到 web\.patch-backup\<时间戳>）
│   ├── index.html
│   ├── src/stores/app.ts
│   ├── src/layout/index.vue
│   ├── src/router/index.ts
│   ├── src/views/wms/side-menu.vue
│   ├── src/views/wms/twin/index.vue
│   └── public/twin/**      ← 孪生页面（含本地 three.js，共 2 MB）
├── digital-twin/           ← 同一份孪生页面的「独立可跑」版本（serve.mjs / start.cmd / selfcheck / 冒烟测试）
└── backend/
    ├── twin-single/twin.go ← 后端孪生网关（单文件版，推荐）
    ├── apply-single.ps1    ← 单文件版落位（1 文件 + 2 行注册，含 go build 验证）
    ├── twin/               ← 同功能模块化版（符合项目 AGENTS.md 分包规范，可选）
    └── apply.ps1           ← 模块化版落位
```

> `web-patch/public/twin` 与 `digital-twin` 是同一份页面代码：前者用于嵌进后台，后者用于单机/离线演示。

## 四、原版 mini-wms 联调记录（历史数据）

| 项目 | 方法 | 结果 |
|---|---|---|
| 前端构建 | `npm run web:build` | 通过，产出 `twin-*.js` 分包 |
| 品牌清理 | 构建产物 grep `宝信\|baosight` | **0 处** |
| 浏览器标题 | `dist/index.html` | `无人行车数字孪生系统` |
| 后端编译 | `go build -o bin/api.exe cmd/api/main.go` | 通过 |
| 库区几何 | `POST /api/v1/wms/twin/warehouse` | 804 库位 / 2 行车 / 5 机组 / 18 料口 |
| 实时帧 | `POST /api/v1/wms/twin/snapshot` | 行车位姿 + 材料 + 传感器物理量齐全 |
| 实时推送 | `GET /api/v1/wms/twin/stream`（SSE） | 4 秒 79 帧 ≈ 20 Hz |
| 优化预测 | `POST /api/v1/wms/twin/optimize_preview` | 旧参数下的历史记录，当前工况见上文 |
| 传感器上报 | `POST /api/v1/wms/twin/sensor_ingest` | 滑窗 avg 4.95 / p95 5.1 |
| 孪生页面自检 | `digital-twin/selfcheck.html` | `ok=1`、110 draw call、非背景像素 74.9% |
| 页面接后端 | `?http=1&diag=1`（经 serve.mjs 代理） | `slots=804 cranes=2` → `connected: source=http` → SSE 已建立 |

## 五、三维运动学（容易被做错）

门架（大车）**只沿 X 轴**行走，横向由小车、垂直由吊具承担；`group.position.z` 恒为 0。详见 `README-2.0.md` 第 5.6 节。

## 六、回滚 / 卸载

| 改了什么 | 怎么退 |
|---|---|
| 前端补丁 | 把 `web\.patch-backup\<时间戳>\` 下的文件覆盖回 `web\` 对应位置（脚本每次运行都会自动备份） |
| 后端补丁 | 还原 `internal\api\routes.go.<时间戳>.bak`，删除 `internal\api\features\twin\` |
| 完全不想要 | 两个脚本都只做拷贝与 2 行插入，按上表删掉即可回到原始后台 |