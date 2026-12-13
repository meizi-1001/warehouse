# 机创赛 · 无人行车数字孪生体（参赛交付包）

> **本包包含全部改造内容；你的实习项目 `F:\实习\实习` 保持原样，未被改动。**
> 需要把改动落到实习项目上时，跑本包里的两个脚本即可（幂等、自动备份、可回滚）。

## 零、最快打开方式（双击即可，不需要服务器/网络）

```
F:\机创赛\single\index.html      ← 数字孪生驾驶舱（单文件）
```

- 单文件页面：three.js + 场景 + 引擎 + 样式全部内联在这一个 html 里（约 1.36 MB）；
- 本地 `file://` 直接可跑，**不需要 Node、不需要 npm、不需要联网**；
- 不含任何公司信息（`宝信 / Baosight / baosteel` 命中 0 次），标题「数字孪生 · 无人行车库区」；
- 双击若被记事本打开：右键 → 打开方式 → Microsoft Edge / Chrome。

### 你的 3D 装配动图页（原「可能的草稿」）

那一页用的是 **21 个本地 glTF 模型 + DRACOLoader**，浏览器要求 http 协议加载，没法塞进单文件 html，
所以它放在独立服务版里，**已经整套复制过去了**：

```powershell
cd F:\机创赛\digital-twin
node serve.mjs           # 或双击 start.cmd
# 打开： http://127.0.0.1:7788/index.html   ← 左侧菜单：3D场景 / 数据库展示 / 数字孪生 / 坐标调试
#       http://127.0.0.1:7788/twin.html    ← 数字孪生驾驶舱
#       http://127.0.0.1:7788/warehouse-3d.html    ← 3D场景（装配动图）
#       http://127.0.0.1:7788/db.html              ← 数据库展示（4 张表）
#       http://127.0.0.1:7788/warehouse-debug.html ← 坐标调试
```

已复制的内容：`models/`（21 个 glTF）、`vendor/three-0.160.0/`（含 GLTFLoader/DRACOLoader/OrbitControls）、
`draco/`（wasm 解码器）、`warehouse-3d.html`（3D场景）、`warehouse-debug.html`（坐标调试）。
首页 `index.html` 现在是**左侧菜单外壳**（3D场景 / 数据库展示 / 数字孪生驾驶舱 / 坐标调试），四个页面都可切换；你的 3D 动图页本身代码未改，作为菜单第一项。

> 推 GitHub 后，仓库根 `index.html` 是 Pages 入口页（两张卡片：完整系统 / 单文件版）；同步步骤见 **`同步到GitHub.md`**。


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
机创赛/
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

## 四、已验证的事实（可复现）

| 项目 | 方法 | 结果 |
|---|---|---|
| 前端构建 | `npm run web:build` | 通过，产出 `twin-*.js` 分包 |
| 品牌清理 | 构建产物 grep `宝信\|baosight` | **0 处** |
| 浏览器标题 | `dist/index.html` | `无人行车数字孪生系统` |
| 后端编译 | `go build -o bin/api.exe cmd/api/main.go` | 通过 |
| 库区几何 | `POST /api/v1/wms/twin/warehouse` | 804 库位 / 2 行车 / 5 机组 / 18 料口 |
| 实时帧 | `POST /api/v1/wms/twin/snapshot` | 行车位姿 + 材料 + 传感器物理量齐全 |
| 实时推送 | `GET /api/v1/wms/twin/stream`（SSE） | 4 秒 79 帧 ≈ 20 Hz |
| 优化预测 | `POST /api/v1/wms/twin/optimize_preview` | 节拍 75.43 s → 67.59 s（−10.39%） |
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