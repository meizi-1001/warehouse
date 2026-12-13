# 无人行车库区 · 单文件演示页（菜单 + 数据库展示 + 数字孪生）

## 怎么打开

**双击 `index.html`** 即可（本地 `file://`，不需要服务器、不需要网络）。

- 约 **2.15 MB** 单文件：three.js、孪生引擎、数据库展示页、演示数据**全部内联**；
- 界面：**左侧菜单**（3D场景 / 数据库展示 / 数字孪生驾驶舱），右侧内容区；
- 默认进「数据库展示」；也可用参数直达：
  - `index.html?page=db`（数据库展示）
  - `index.html?page=twin`（数字孪生驾驶舱）
  - `index.html?page=scene`（3D场景，会提示需本地服务）
- 无任何公司信息（`宝信 / Baosight / baosteel` 命中 0），标题「无人行车库区 · 演示系统（单文件）」。

> 如果双击变成记事本：右键 → 打开方式 → Microsoft Edge / Chrome。

## 关于 3D场景

3D场景那一页要加载 **21 个 glTF 模型（约 54 MB）**，浏览器不允许 `file://` 读取，所以**没有**打进单文件。
菜单里保留「3D场景」入口，点击会显示说明；要看它请用本地服务版：

```powershell
cd F:\机创赛\digital-twin
node serve.mjs            # 或双击 start.cmd
# 打开 http://127.0.0.1:7788/index.html → 左侧「3D场景」
```

## 里面有什么

| 页面 | 内容 |
|---|---|
| 数据库展示 | 6 个统计卡（库位 804 / 占用 498 / 材料 / 行车 2 / 执行中指令 / 平均节拍）+ 4 张表（材料/库位/行车/指令）+ 搜索 + 分页（15 条/页）+ 导出 CSV；数据为演示数据（库位/行车取真实配置，材料/指令合成） |
| 数字孪生驾驶舱 | 三维库区（门架只沿 X 走、小车横移、吊钩升降）+ 实时映射 + 多物理量（振动/温度/电流/功率/能耗/健康度）+ 运行 KPI + 设计迭代优化（调参→预测→下发）+ 传感器互动（磨损/冲击/偏载/丢包）+ 时间轴回放 + 导出 CSV |
| 3D场景 | 需本地服务（见上） |

## 重新生成（改了源码之后）

```powershell
cd F:\机创赛\single\_build

# 1) 先把孪生页打成一个内联版（three.js 打包 + CSS/JS 内联）
node build-single.mjs "F:\机创赛\digital-twin" ".twin-inline.html" "twin.html"

# 2) 再把「菜单 + 数据库 + 孪生」合成单文件
node build-single-app.mjs ".twin-inline.html"
```

依赖：本机 Node.js ≥ 18 + `F:\实习\实习\mini-wms\web\node_modules` 里的 rolldown（项目自带）。
第二个脚本会自动内联 `digital-twin/db.html` 与 `digital-twin/data/mock-db.js`，并做自检（关键符号 + 无公司印记）。
