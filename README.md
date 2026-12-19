# 墨舟 Mozhou

> 多书源阅读、云端书架与读者标签社区。  
> 版本 **v0.2.0** · Node.js + SQLite + 原生 Web/PWA · 无前端构建步骤

墨舟把「找书、读书、藏书、评书」放在一个跨端应用里：番茄小说和起点中文网的官方公开免费章节可以直接阅读，纵横中文网和晋江文学城提供书目资料与官方阅读入口；登录后书架、阅读进度与阅读设置保存在云端；读者可以为书城里的书添加标签并投票，再用标签找书、看榜单。

> **内容边界**：墨舟只呈现各平台官方公开的免费章节与公开资料，不提供付费内容、不绕过付费墙、不搬运盗版全文。需要付费的部分一律回到官方平台阅读。  
> **测试阶段**：本地导入和站内阅读目前面向演示与个人使用；对外运营前请自行确认书源条款、内容版权与当地合规要求。

> **本机两个服务**（均需先启动）：主应用 <http://127.0.0.1:4399/>；静态官网与下载中心 <http://127.0.0.1:4400/>（`npm run site`）。官网下载的 Windows 本地包与源代码包位于 `website/downloads/`。  
> **GitHub 发布**：源码仓库 <https://github.com/linxiklk/mozhou>；静态官网（GitHub Pages）<https://linxiklk.github.io/mozhou/>。

![书城首页](tests/screenshots/01-home-desktop.png)

## 功能一览

| 需求 | 实现 |
| --- | --- |
| 登录与云端保存 | 邮箱 + 密码注册/登录；密码使用 scrypt 加盐哈希；30 天 HttpOnly 会话 Cookie。登录后云端保存书架、阅读进度、阅读设置与本地导入（仅本人可见）。 |
| 多平台查书 | 已接入 4 个主流平台：**番茄小说、起点中文网、纵横中文网、晋江文学城**。前两个支持站内读免费章节；后两个提供公开资料并跳转官方页面。 |
| 本地书籍导入 | 登录后上传 TXT / EPUB（单个 ≤ 25 MB），服务端解析章节并加入云端书架，仅自己可见，不进入公开榜单和读者标签。 |
| 标签化 | 登录读者可以给书城书籍添加标签、点「同意 / 不同意 / 取消」。标签按同意票从多到少排列，并实时显示票数条；同一读者对同一标签只计一票。 |
| 查书 | 「找书」页可按最多 5 个标签查询，支持「全部包含 / 包含任一」两种方式；结果按相关标签的同意票总和、阅读人数、书名排序。 |
| 排行榜 | 只有两个榜：**总榜**（按去重阅读人数）与**标签榜**（按该标签的同意票数）；算法与规则直接展示在页面上。 |
| 流媒体预留 | 「媒体」页预留视频、音频、短视频、直播四类展示位，并预留 `/api/media` 数据结构，为预告片、有声书、作者访谈、直播回放等留好位置；当前不提供上传或播放。 |

### 书源能力

| 书源 | 首页推荐 | 搜索 | 详情/目录 | 站内阅读 | 说明 |
| --- | --- | --- | --- | --- | --- |
| 番茄小说 | 有 | 有 | 有 | 官方免费章节 | 正文字体映射解码；付费/未解锁章节直接拦截 |
| 起点中文网 | 有 | 有 | 有 | 官方免费章节 | 付费章节不返回正文，仅提供官方入口 |
| 纵横中文网 | — | 有 | 资料页 | — | 信息检索 + 官方链接 |
| 晋江文学城 | — | 有 | 资料页 | — | GBK 页面解码；资料检索 + 官方链接 |
| 本地导入 | — | — | 有 | 仅本人 | TXT、EPUB；私有，不公开 |

「查询市面上所有小说」在字面上无法由单一应用穷尽，墨舟的做法是**可扩展的书源注册表**：当前接入上述四个平台，后续书源按 `src/adapters/` 的接口增加即可。

## 页面预览

| 官网首页 | 官网手机端 |
| --- | --- |
| ![官网首页](tests/screenshots/21-site-desktop.png) | ![官网手机端](tests/screenshots/23-site-mobile.png) |

| 按标签找书 | 标签榜 |
| --- | --- |
| ![按标签找书](tests/screenshots/04-tags-desktop.png) | ![标签榜](tests/screenshots/06-rankings-tag.png) |

| 阅读设置 | 目录 |
| --- | --- |
| ![阅读设置](tests/screenshots/13-reader-settings.png) | ![目录](tests/screenshots/15-reader-catalog.png) |

| 手机首页 | 手机阅读 |
| --- | --- |
| ![手机首页](tests/screenshots/18-home-mobile.png) | ![手机阅读](tests/screenshots/20-reader-mobile.png) |

应用验收的 20 张截图由 `npm run test:ui` 自动生成，官网的 4 张截图由 `npm run test:site` 自动生成，全部位于 [tests/screenshots](tests/screenshots/)。

## 快速开始

### 环境要求

- **Node.js ≥ 22.13**（使用内置 `node:sqlite`；开发与验收环境为 Node.js 26.13）
- 现代浏览器：Chrome / Edge（桌面与 Android）、Safari（iOS）
- 首次运行界面测试需要本机有 Chrome；当前 Windows 默认路径为 `C:\Program Files\Google\Chrome\Application\chrome.exe`，可通过 `CHROME_PATH` 指定

### 启动

```powershell
cd D:\richang\mozhou
npm install
npm run seed      # 初始化演示账号、书籍、标签、阅读人数（需要联网读取书源）
npm run dev       # 或 npm start
```

打开 <http://127.0.0.1:4399>。前端使用原生 ES Modules，没有打包/编译步骤；修改 `public/` 后刷新即可。

### 演示账号

运行 `npm run seed` 后可用下列账号登录（密码相同）：

| 邮箱 | 显示名 | 密码 |
| --- | --- | --- |
| demo1@mozhou.local | 阿舟 | `Mozhou@2026` |
| demo2@mozhou.local | 晚灯 | `Mozhou@2026` |
| demo3@mozhou.local | 听雨 | `Mozhou@2026` |
| demo4@mozhou.local | 山月 | `Mozhou@2026` |
| demo5@mozhou.local | 松风 | `Mozhou@2026` |

也可以直接注册新账号。种子脚本可重复执行，不会重复创建账号、书籍或预置标签。

### 常用命令

| 命令 | 作用 |
| --- | --- |
| `npm start` | 启动服务（默认 `127.0.0.1:4399`） |
| `npm run dev` | 启动并监听服务端文件改动 |
| `npm run site` | 启动静态官网与下载中心（默认 `127.0.0.1:4400`） |
| `npm run seed` | 写入演示数据（演示账号 / 书籍 / 标签 / 阅读人数 / 书架进度） |
| `npm run package:release` | 重新构建源码包、Windows 本地包、`manifest.json` 与 `SHA256SUMS.txt` |
| `npm test` | API 冒烟测试：自动启动临时端口与临时存储，26 项检查 |
| `npm run test:ui` | 浏览器界面验收：13 组断言并生成 20 张截图（需要先启动服务） |
| `npm run test:site` | 官网验收：下载清单、真实下载链接、桌面/手机布局与移动导航，生成 4 张截图（需要先启动官网） |

### 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `4399` | 监听端口 |
| `HOST` | `127.0.0.1` | 监听地址；容器或局域网部署时设为 `0.0.0.0` |
| `MOZHOU_STORAGE` | `./storage` | 数据根目录（SQLite、上传文件、封面缓存） |
| `MOZHOU_DB` | `$MOZHOU_STORAGE/mozhou.db` | SQLite 数据库文件 |
| `PUBLIC_ORIGIN` | 空 | 对外访问的完整 HTTPS 源（如 `https://reader.example.com`）；设置后会话 Cookie 自动加 `Secure` |
| `SITE_PORT` | `4400` | 本地官网预览端口 |
| `SITE_HOST` | `127.0.0.1` | 本地官网监听地址 |

数据目录默认包含：`storage/mozhou.db`（账号、书架、进度、标签、榜单记录、书籍缓存）、`storage/uploads/`（导入文件）、`storage/covers/`（封面缓存）。备份时整体复制 `storage/` 即可。

## 官网与发布包

官方静态站放在 `website/`，不依赖框架或外部 CDN：首页介绍、深色阅读展示、功能说明、真实应用截图、Windows/源码双下载区、FAQ 与流媒体预留说明都在一个页面里。

### 本地预览与下载

```powershell
# 终端 1：主应用
npm start

# 终端 2：官网与下载中心
npm run site
```

- 官网：<http://127.0.0.1:4400/>
- 下载区：<http://127.0.0.1:4400/#downloads>
- Windows 本地包：[mozhou-0.2.0-windows-x64.zip](website/downloads/mozhou-0.2.0-windows-x64.zip)（约 34.6 MB，已内置 Node.js v22.24.0 运行时与初始化后的演示数据库，解压后双击 `start.cmd`）
- 源代码包：[mozhou-0.2.0-source.zip](website/downloads/mozhou-0.2.0-source.zip)（约 9.0 MB，含 README、测试、官网源码与打包脚本，不含 `node_modules`、`storage` 与下载产物）
- 清单与校验：[manifest.json](website/downloads/manifest.json)、[SHA256SUMS.txt](website/downloads/SHA256SUMS.txt)。页面打开后会读取清单，自动填入文件大小与 SHA-256，并支持一键复制。

### 重新构建发布包

```powershell
npm run package:release
```

`scripts/build-release.mjs` 会做三件事：打包源码；解压缓存中的 Node.js v22.24.0 win-x64 运行时、复制 Windows 启动脚本、用内置 Node 现场执行一次 `seed.mjs` 后打成 Windows 包；最后写入 `website/downloads/manifest.json` 与 `SHA256SUMS.txt`。

- 首次构建若 `dist/.cache/node-v22.24.0-win-x64.zip` 不存在，会从 nodejs.org 下载并校验；本机已缓存校验记录，可离线复用。
- 构建时如网络不可用，演示数据初始化可能失败；此时需联网重试。
- 源码包与 Windows 包的体积、SHA-256 会随每次构建变化，`site.js` 不写死这些值，只读取 `manifest.json`。
- Windows 包内的 `使用说明.txt` 面向普通用户；`packaging/windows/start.cmd` 支持 `PORT` 环境变量，默认用内置 Node 启动主应用并尝试打开浏览器。

### 官网、GitHub 与发布

1. 把 `website/` 整个目录上传到任意静态托管（GitHub Pages、Cloudflare Pages、自有静态服务器均可），`downloads/` 一并保留；下载区全部使用相对链接。
2. 打开 `website/site-config.js`：
   - `webAppUrl` 改成主应用部署后的公开 HTTPS 地址；
   - `repoUrl` 已填为 `https://github.com/linxiklk/mozhou`（留空时页脚只显示“待授权公开”，不会出现可点击的空链接）；
   - 如果下载文件改放到对象存储/CDN，把 `downloads.windows` 与 `downloads.source` 换成完整 URL。
3. 主应用真正上线时，按上一节把 Node 服务部署到可访问主机并设置 `PUBLIC_ORIGIN`；静态官网本身不含后端，不能单独提供登录与云端同步。
4. 当前仓库：源码在 `main` 分支，官网在 `gh-pages` 分支根目录（即 `website/` 的内容），GitHub Pages 从 `gh-pages` 读取。更新官网时重新执行 `npm run package:release` 与 `npm run test:site`，提交并推送 `main`，再把 `website/` 重新发布到 `gh-pages`。
5. GitHub Pages 提供的是静态官网和下载包，不会执行 Node 后端；登录、云端同步、书源与标签功能都在主应用服务中。

## 多端与云端部署

墨舟的跨端形态是**响应式网页 + 可安装 PWA**：手机（Android / iPhone）、Windows 电脑和普通浏览器访问的是同一套页面，登录同一个账号即可同步云端数据。PWA 的离线外壳与「安装到桌面/主屏幕」需要 **HTTPS**（`localhost` 除外）。

### 让手机和电脑都能访问

1. 准备一台可被各端访问的服务器（或云主机），把本目录部署上去并持久化 `MOZHOU_STORAGE`。
2. 用 Caddy / Nginx 等反向代理提供 HTTPS，把域名转发到 `127.0.0.1:4399`。
3. 以生产环境变量启动服务：

```powershell
$env:PUBLIC_ORIGIN = "https://reader.example.com"
$env:HOST = "127.0.0.1"
npm start
```

Caddy 示例（自动申请证书）：

```caddyfile
reader.example.com {
    reverse_proxy 127.0.0.1:4399
}
```

仓库附带了 [Dockerfile](Dockerfile) 与 [docker-compose.yml](docker-compose.yml) 作为容器化部署起点：

```bash
docker compose up -d --build
docker compose exec mozhou node scripts/seed.mjs   # 首次初始化演示数据
```

> 本机没有安装 Docker，容器文件未在当前环境实测；Node 24 镜像满足 `node:sqlite` 的版本要求。生产环境请设置真实的 `PUBLIC_ORIGIN` 并放在 HTTPS 反向代理之后。

### 安装为应用

| 平台 | 操作 |
| --- | --- |
| **Windows 电脑** | 用 Edge 打开站点 → 地址栏右侧「安装 墨舟」或「应用 → 将此站点作为应用安装」；Chrome 菜单「投放、保存和分享 → 将页面作为应用安装」。会得到独立窗口、开始菜单/任务栏入口。 |
| **Android 手机** | 用 Chrome 打开 HTTPS 站点 → 菜单「安装应用 / 添加到主屏幕」。 |
| **iPhone / iPad** | 用 Safari 打开 HTTPS 站点 → 分享按钮 → 「添加到主屏幕」。 |
| **普通网页端** | 任意现代浏览器直接访问同一个地址。 |

### 应用商店安装包（可选）

仓库提供 [native/README.md](native/README.md) 与 [native/capacitor.config.example.json](native/capacitor.config.example.json)：用 Capacitor 把已部署的 HTTPS 站点包成 Android / iOS 原生壳，复用同一套云端与登录体系。

当前仓库**不包含**已签名或已编译的 APK / IPA：iOS 需要 macOS + Xcode，Android 需要 Android Studio / SDK 与签名证书，均需在你的构建环境完成；Windows 可直接使用上面的 PWA 安装。此处没有声称这些二进制已经构建或通过商店审核。

## 榜单规则

### 总榜：去重阅读人数

- 统计对象：在墨舟中打开过免费章节正文的读者，按「账号或设备读者标识 × 书」去重；同一账号/设备反复阅读只计 1 人。
- 主排序：`去重阅读人数` 从高到低。
- 并列时依次比较：`近 7 日活跃读者数` → `章节打开次数` → `最近阅读时间`。
- 说明：游客首次打开章节会获得一个 `mz_reader` 设备标识，因此游客阅读也会被计为一个去重读者；清空 Cookie 后再次阅读会被视为新读者。只有能站内阅读的外部长篇进入总榜；本地导入书、纯资料型书目不进入总榜。

### 标签榜：标签同意票

- 统计对象：某一标签下所有公开书城书籍，按该书在这个标签上获得的 `同意票数` 从高到低排列。
- 并列时依次比较：`不同意票数` 较少者优先 → `去重阅读人数` 较多者优先 → `最近阅读时间` 较新者优先。
- 标签列表/标签找书的相关排序：相关标签的同意票合计 → 阅读人数 → 书名。「全部包含」要求每本候选书都带有全部所选标签；「包含任一」只需命中任意一个。

榜单算法文案与字段由后端下发，页面上直接展示，未使用点击量、收藏量或付费权重来替代阅读人数/同意票。

## 测试与验收

### API 冒烟测试

```powershell
npm test
```

`scripts/smoke.mjs` 会为每次运行启动独立临时端口、临时数据库与上传目录，不污染 `storage/`；覆盖 26 项检查：健康检查、书源列表、首页、四源搜索、各来源详情/元数据、免费章节正文、付费章节 403 拦截、封面代理与 SSRF 拦截、注册/登录/退出、云端书架/进度/设置及跨用户隔离、TXT 导入（多编码）、EPUB 导入、越权与坏文件、级联删除、标签新增/重复/投票/排序、标签找书、总榜去重阅读人数、本地书不入榜、标签榜排序、媒体预留位、404/405 错误包装。

> 测试会访问真实公开书源，因此需要网络；若平台临时限流或改版，个别书源断言可能失败，请先重试并查看终端定位信息。

### 浏览器界面验收

```powershell
npm start                 # 另开一个终端并保持运行
npm run test:ui
```

`tests/ui-smoke.mjs` 通过本机 Chrome DevTools Protocol 完成真实浏览器验收，不是纯接口测试。共 13 组：

1. 书城首页、英雄区与全部懒加载封面
2. 搜索表单提交、四源结果、起点来源筛选
3. 标签找书：点选、全部/任一模式、清空
4. 总榜与标签榜切换、按标签重排
5. 游客书架引导、登录弹窗、云端同步书架
6. TXT 上传、自动入架、本地详情与阅读、键盘翻章、删除
7. 书籍详情：加入/移出书架、标签同意/取消、添加标签
8. 阅读器：免费正文、设置抽屉、夜间主题与字号持久化、目录搜索、键盘翻章、付费章节拦截页
9. 媒体中心四个预留位
10. PWA manifest 与 Service Worker 可用
11. 退出登录
12. 手机 390×844：首页、标签找书、番茄阅读器与横向溢出检查
13. 全过程脚本错误、HTTP 错误与网络失败检查

验收会真实修改演示数据（例如给《凡人修仙传》添加测试标签、写入阅读进度和新增演示读者）；如需恢复干净的演示状态，重新执行 `npm run seed`。每次运行后截图在 `tests/screenshots/01-*.png` 至 `20-*.png`。失败时会额外保存 `_failure.png` 并打印页面状态。

界面测试默认访问 `http://127.0.0.1:4399`，可用环境变量 `BASE_URL` 指向其他地址；Chrome 路径可用 `CHROME_PATH` 覆盖。在受限沙箱中启动 Chrome 可能需要放宽权限或改用普通终端执行。

### 官网验收

```powershell
npm run site              # 另开一个终端并保持运行
npm run test:site
```

`tests/site-smoke.mjs` 会校验静态首页、`manifest.json`、`SHA256SUMS.txt` 与两个下载 ZIP 的真实大小/SHA-256 一致性，再用真实 Chrome 在桌面 1440×1000 与手机 390×844 下检查页面结构、清单回填、图片加载、内容浮现、SHA-256 复制提示、移动导航开合与横向溢出，并生成 `tests/screenshots/21-site-desktop.png` 至 `24-site-mobile-nav.png`。官网验收只依赖 Node 本地静态服务器，不需要先启动主应用。

## 目录结构

```text
mozhou/
├─ server.mjs                    # 原生 HTTP 服务、路由、静态资源、图片代理
├─ site-server.mjs               # 官网静态预览服务器（端口 4400）
├─ src/
│  ├─ config.mjs                 # 端口、存储目录、Cookie、限制与白名单
│  ├─ db.mjs                     # node:sqlite 建表与访问助手
│  ├─ auth.mjs                   # scrypt 密码、会话、Cookie 与读者标识
│  ├─ adapters/                  # fanqie / qidian / zongheng / jinjiang / registry
│  ├─ lib/                       # http、缓存、文本、错误
│  └─ services/                  # catalog、tags、rankings、library、import、media
├─ public/
│  ├─ index.html  styles.css     # 页面外壳与完整视觉样式
│  ├─ core.js                    # 状态、API、设置、弹窗、Toast、通用工具
│  ├─ views-home.js              # 书城 + 搜索
│  ├─ views-explore.js           # 标签找书 + 榜单 + 媒体
│  ├─ views-library.js           # 书籍详情 + 云端书架 + 导入
│  ├─ reader.js  app.js          # 阅读器与路由/全局事件/启动
│  ├─ manifest.webmanifest  sw.js  icons/
├─ data/fanqie-font-map.json     # 番茄正文字体映射
├─ scripts/
│  ├─ seed.mjs                   # 演示数据
│  ├─ smoke.mjs                  # API 冒烟测试
│  ├─ build-release.mjs          # 源码包 / Windows 包 / 下载清单构建
│  └─ make_icons.py              # 应用图标生成脚本
├─ tests/
│  ├─ ui-smoke.mjs               # 浏览器界面验收（无额外 npm 依赖）
│  ├─ site-smoke.mjs             # 官网与下载链接验收
│  └─ screenshots/               # 验收截图
├─ website/
│  ├─ index.html  styles.css  site.js  site-config.js
│  ├─ assets/                    # 官网截图与品牌图
│  └─ downloads/                 # 发布包、manifest 与校验和（npm run package:release 生成）
├─ packaging/windows/            # start.cmd 与 Windows 使用说明
├─ native/                       # Capacitor 壳配置示例与说明
├─ storage/                      # 运行后生成：数据库、上传、封面缓存
├─ Dockerfile  docker-compose.yml
└─ README.md
```

## API 速览

所有 `/api/*` 响应为 JSON（图片代理除外）；错误统一为 `{ "error": true, "code": "...", "message": "...", ... }`。主要接口：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health`、`/api/sources`、`/api/home`、`/api/media` | 健康状态、书源能力、书城首页、媒体预留数据 |
| GET | `/api/search?q=&source=all` | 聚合搜索；`source` 可为 `all/fanqie/qidian/zongheng/jinjiang` |
| GET | `/api/book/:source/:bookId` | 书籍详情、免费目录、公开标签；本地书需登录且仅本人可见 |
| GET | `/api/chapter/:source/:bookId/:chapterId` | 免费章节正文；付费/资料型/未登录本地书返回明确错误码 |
| GET | `/api/image?url=` | 白名单主机封面代理（缓存 + SSRF 防护） |
| POST | `/api/auth/register`、`/api/auth/login`、`/api/auth/logout` | 注册、登录、退出；`GET /api/auth/me` 取当前用户 |
| GET | `/api/me/sync`、`/api/me/shelf`、`/api/me/progress`、`/api/me/settings` | 云端同步读取（需登录） |
| POST/DELETE | `/api/me/shelf`、`/api/me/shelf/:source/:bookId`、`/api/me/progress`、`/api/me/settings` | 云端书架、进度与阅读设置修改 |
| GET/POST/DELETE | `/api/me/imports`、`/api/me/import?filename=`、`/api/me/imports/:bookId` | 本地书籍导入与删除 |
| GET/POST | `/api/tags`、`/api/tags/search`、`/api/books/:source/:bookId/tags` | 热门标签、按标签找书、某本书的读者标签 |
| POST/PUT | `/api/books/:source/:bookId/tags`、`.../tags/:bookTagId/vote` | 新增标签（自动 +1 同意）、投票（`1` 同意 / `-1` 不同意 / `0` 取消） |
| GET | `/api/rankings/total`、`/api/rankings/tag?tag=` | 阅读总榜、标签榜 |

限制摘要：JSON 请求体 ≤ 512 KB；导入文件 ≤ 25 MB；标签名去空白、统一大小写与全半角后 ≤ 20 字；每本书最多 30 个标签；每位读者每个标签 1 票；封面代理仅允许字节、阅文、纵横、晋江等配置内主机，不抓取内网地址。

## 已知限制与后续方向

- **书源不是字面意义的全网**：当前为四个平台的公开接口/页面；未接入的网站需要新增适配器。外部接口可能限流、超时或改版，失败时会降级为提示或部分结果，不会伪造数据。
- **纵横/晋江只提供资料检索与官方跳转**：不提供这两站的站内正文；搜索每源返回首屏结果，尚不做跨站重复书目合并。
- **账号体系是最小可用版本**：已实现邮箱注册/登录/退出、30 天会话与云端同步；尚未做邮箱验证、找回密码、第三方登录、管理后台与标签审核。当前没有对敏感词/刷票做专门治理，开放公网前应补充限流、审计与内容治理。
- **存储是单机 SQLite**：适合测试与中小规模自托管；更大规模或多实例部署需要迁移到 PostgreSQL/Redis，并把上传与缓存迁到对象存储。
- **本地导入是通用解析**：TXT 按章节标题正则拆分，EPUB 读取正文文档；复杂排版、扫描版 PDF/图片、加密电子书不在支持范围，导入文件仅本人可见。
- **流媒体只预留位置与数据**：媒体页与 `/api/media` 已占位，尚未接入视频/音频上传、转码、播放或版权内容。
- **原生壳未随仓库编译**：PWA 可直接安装到 Windows / Android / iPhone；App Store / Google Play 安装包需按 `native/README.md` 自行生成与签名，当前未做真机商店上架验证。
- **GitHub 已发布，主应用尚未公网部署**：源码仓库为 <https://github.com/linxiklk/mozhou>，静态官网与下载中心通过 GitHub Pages 发布在 <https://linxiklk.github.io/mozhou/>。`webAppUrl` 仍指向本机 `http://127.0.0.1:4399/`，只能在当前电脑使用；要让手机与外部用户访问完整功能，需要先把主应用部署到公网 HTTPS 地址并替换此配置。GitHub Pages 只托管静态官网和下载包，不运行后端。GitHub 授权通过设备码完成，项目文件中不保存任何 GitHub 密码或令牌。
- **Windows 包构建依赖网络初始化演示数据**：本机已构建并校验过 Windows 包；首次在没有网络的机器上重新执行 `npm run package:release` 可能因书源不可达而失败，日常使用已生成的包不需要再次构建。
- **演示数据与验收**：`npm run seed` 需要联网；界面验收在真实公开书源上运行，会受平台响应速度影响。

## 第三方与版权说明

- 番茄正文字体映射数据来自开源项目 `Maicy0609/fanqie-dl` 的 `font_map.py`（其仓库标注 AGPL-3.0），本项目仅保存映射表 `data/fanqie-font-map.json` 并在本地解码使用，详见种子/适配器内注释。
- 所有书籍信息、封面、正文与商标归原作者及对应平台所有；墨舟只做个人阅读工具与公开信息索引，不主张对第三方内容拥有权利。
- 本项目当前处于测试版阶段，未声明对外开源许可证；如需公开发布，请先补充许可证、隐私政策与内容投诉渠道。
