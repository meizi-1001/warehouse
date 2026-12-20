# 同步到 GitHub（含 Pages 在线演示）· 一步步照做

> 仓库位置：`F:\机创赛`（已 `git init`）。下面命令都在**你自己的 PowerShell**里执行（我这边沙箱跑不了 git push）。
> 目标：推上去后，把 `https://<你的用户名>.github.io/<仓库名>/` 发给人就能在线看。

---

## 0. 先决条件

- 已装 Git（`git --version` 有输出即可，你现在是 2.55）；
- 有 GitHub 账号；
- 本目录约 **62 MB**（其中 `digital-twin\models` 54 MB）。GitHub 单文件上限 100 MB、Pages 站点上限 1 GB，都在范围内。

**要不要带 54 MB 模型？**

| 选择 | 效果 | 做法 |
|---|---|---|
| **带（推荐）** | Pages 上「3D场景」也能正常加载模型 | 什么都不用改 |
| 不带 | 仓库约 8 MB，但在线版「3D场景」打不开；单文件版、数据库、孪生不受影响 | 在 `.gitignore` 里加 `digital-twin/models/`、`digital-twin/vendor/`、`digital-twin/draco/` |

---

## 1. 本机一次性配置（U 盘 exFAT 必做）

```powershell
# 1) 允许 git 操作这个 U 盘目录（exFAT 不记录文件属主，不加会报 dubious ownership）
git config --global --add safe.directory 'F:/机创赛'

# 2) 提交身份（没有配过才需要）
git config --global user.name  "你的名字"
git config --global user.email "你的邮箱@example.com"

# 3) 顺手解决 Windows 换行警告（可选）
git config --global core.autocrlf true
```

---

## 2. 本地首次提交

```powershell
cd F:\机创赛
git add -A
git commit -m "feat: 无人行车库区数字孪生演示（3D场景 + 数据库展示 + 孪生驾驶舱）"
git branch -M main
```

> 如果提示 `nothing to commit`，说明之前已提交过，跳过即可。

---

## 3. 建远程仓库（网页操作，1 分钟）

1. 打开 <https://github.com/new>
2. **Repository name**：例如 `crane-digital-twin`
3. 选 **Public**（免费账号用 Pages 必须公开；私有仓库要 Pro 才能开 Pages）
4. **不要**勾 "Add a README / .gitignore / license"（本地已有）
5. 点 **Create repository**，复制页面上的仓库地址，形如
   `https://github.com/<用户名>/crane-digital-twin.git`

---

## 4. 认证（二选一）

### 方式 A：HTTPS + Personal Access Token（最快）

1. GitHub → 右上头像 → **Settings** → 左栏 **Developer settings**
2. **Personal access tokens** → **Tokens (classic)** → **Generate new token (classic)**
3. Note 随便填（如 `local-push`），Expiration 选 30 天，勾选 **`repo`**
4. **Generate token** → 复制那串 `ghp_...`（只显示一次）
5. push 时提示 `Username / Password`：用户名填 GitHub 用户名，**密码粘贴 token**

### 方式 B：SSH（长期更省事）

```powershell
ssh-keygen -t ed25519 -C "你的邮箱@example.com" -f $env:USERPROFILE\.ssh\id_ed25519
# 一路回车（不想设密码就空着）
Get-Content $env:USERPROFILE\.ssh\id_ed25519.pub | Set-Clipboard
# 打开 https://github.com/settings/keys → New SSH key → 粘贴 → Add
ssh -T git@github.com     # 出现 "Hi <用户名>!" 即成功
```

用 SSH 时，第 5 步的地址改成 `git@github.com:<用户名>/crane-digital-twin.git`。

---

## 5. 关联并推送

```powershell
cd F:\机创赛
git remote add origin https://github.com/<用户名>/crane-digital-twin.git
git push -u origin main
```

> 已经有 origin 要换地址：`git remote set-url origin <新地址>`

推送时会显示进度；62 MB 首次通常 1~3 分钟（取决于上传带宽）。

---

## 6. 开启 Pages（在线演示）

1. 仓库页 → **Settings** → 左栏 **Pages**
2. **Build and deployment** → Source 选 **Deploy from a branch**
3. Branch 选 **main**，目录选 **/ (root)** → **Save**
4. 等 1~3 分钟（Actions 里能看到 `pages build and deployment`）

访问地址：

| 打开 | 地址 |
|---|---|
| **总入口页**（推荐发这个） | `https://<用户名>.github.io/<仓库名>/` |
| 完整演示系统（含 3D场景） | `https://<用户名>.github.io/<仓库名>/digital-twin/index.html` |
| 单文件版（菜单+数据库+孪生） | `https://<用户名>.github.io/<仓库名>/single/index.html` |

根目录的 `index.html` 是入口页，两张卡片分别指向上面两个系统。

---

## 7. 以后改了代码怎么再同步

```powershell
cd F:\机创赛
git add -A
git commit -m "fix: 调整 3D 场景相机高度"
git push
```

Pages 会在推送后 1 分钟左右自动重新部署（不需要手动操作）。

---

## 8. 常见报错对号入座

| 报错 / 现象 | 原因 | 处理 |
|---|---|---|
| `detected dubious ownership` | exFAT 不记录属主 | 执行 §1 的 `safe.directory` |
| `Authentication failed` / `403` | 密码填了账号密码而不是 token | 用 Personal Access Token（§4-A） |
| `Support for password authentication was removed` | 同上 | 同上 |
| `non-fast-forward` / `rejected` | 远程仓库初始化过 README | `git pull --rebase origin main` 后再 `git push` |
| `file is 54.00 MB; this exceeds GitHub's file size limit` 之类 | 单文件超 100 MB | 这里的模型最大 20.6 MB，正常不会触发；若以后加大模型，用 Git LFS |
| Pages 打开 404 | 刚开启需等 1~3 分钟；或访问了根但仓库没有 `index.html` | 等一会；本仓库根有入口页，正常可用 |
| 在线看 3D 场景模型 404 | 大小写不一致（GitHub Pages 路径**大小写敏感**） | 目录 `models/RGV/` 大写，页面里 path 也要一致（当前已一致） |
| 网页打开是「README 的渲染」 | 访问的是仓库根且没有 index.html | 本仓库已有 `index.html`，刷新即可 |
| 中文目录链接出现 `%E9%A1%B5%E9%9D%A2` | 目录名原本是中文 | 已把 `页面` 改名为 `single`，现在全是英文路径 |

---

## 9. 推完自查清单

- [ ] `https://<用户名>.github.io/<仓库名>/` 打开是入口页（两张卡片）
- [ ] 点「完整演示系统」→ 左侧菜单四项都在，点「3D场景」模型能加载
- [ ] 点「数据库展示」→ 6 个统计卡 + 表格有数据
- [ ] 点「数字孪生驾驶舱」→ 三维库区 + 右侧面板正常
- [ ] 直接开 `/single/index.html` → 菜单 + 数据库 + 孪生都在（无 3D场景，属预期）
- [ ] 换手机打开同一链接，确认移动端也能看

---

## 10. 备选：不想用 GitHub

| 平台 | 说明 |
|---|---|
| **Gitee**（国内快） | 新建仓库 → 同样 `git remote add origin https://gitee.com/<用户名>/<仓库>.git` → 推送；到仓库「服务 → Gitee Pages」部署（需实名认证，审核后生效） |
| **Vercel / Netlify** | 导入同一 GitHub 仓库，Root Directory 填 `digital-twin`，构建命令与输出目录留空（纯静态），得到 `https://xxx.vercel.app/` |
| **只发文件** | 直接发 `single\index.html`（约 2.45 MiB）给对方，双击即看，不需要任何平台 |
