# 墨舟原生壳（Capacitor）配置说明

墨舟的 Web 应用本身就是 PWA，可以直接安装到 Windows、Android 和 iPhone 的主屏幕/桌面。本目录给出一条把**已部署的 HTTPS 站点**包装成 Android / iOS 原生壳的路线，便于后续上架应用商店。

> 当前仓库**不包含**已经编译或签名的 APK / IPA，也没有在真机或商店环境验证过。原生壳只是复用云端网页与登录态，不改变内容边界。

## 为什么使用远程 URL

墨舟的页面与 API 同源：登录 Cookie、书架同步、本地导入上传都依赖这个同源关系。最简单可靠的原生壳方案是让 Capacitor WebView 直接加载你部署好的 HTTPS 站点（`server.url`），这样云端地址、Cookie 与 Service Worker 行为都和浏览器一致。

由于页面由远程站点提供，原生壳需要联网才能使用；离线缓存由站点自身的 Service Worker 负责。若以后要做「内置离线资源 + 独立 API 域名」的真正离线原生包，需要先把 API 域名抽成可配置项并处理跨域 Cookie / CORS，本项目当前未实现这一层。

## 前置条件

1. 按根目录 [README](../README.md) 完成云端部署，获得一个可公开访问的 HTTPS 地址（例如 `https://reader.example.com`）。
2. 安装 Node.js 20+（与网页端相同即可）。
3. Android：安装 Android Studio、Android SDK，并准备签名证书。
4. iOS：需要 macOS、Xcode 与 Apple Developer 账号（Windows 上无法构建 iOS 包）。

## 步骤

在 `mozhou/` 目录执行：

```powershell
# 1. 安装 Capacitor（会写入 package.json 的 dependencies / devDependencies；如果只想保持纯网页版，可在单独的分支或副本中做）
npm install @capacitor/core @capacitor/cli @capacitor/android @capacitor/ios

# 2. 使用示例配置，并把 server.url 改成你的 HTTPS 站点
Copy-Item native\capacitor.config.example.json capacitor.config.json
notepad capacitor.config.json

# 3. 添加原生平台
npx cap add android
npx cap add ios

# 4. 同步配置并打开原生工程
npx cap sync
npx cap open android
npx cap open ios
```

`capacitor.config.json` 的关键字段：

| 字段 | 含义 |
| --- | --- |
| `appId` | 应用的包名/Bundle ID，上架前改成自己拥有的反向域名 |
| `appName` | 桌面图标下的应用名称，当前为「墨舟」 |
| `webDir` | 本地网页目录，当前为 `public`；启用 `server.url` 时仅作为兜底资源 |
| `server.url` | 原生 WebView 打开的云端 HTTPS 地址。**必须替换**，且必须是 HTTPS |
| `server.cleartext` | 保持 `false`，不要为远程站点开启明文 HTTP |

## 平台备注

- **Android**：在 Android Studio 中配置 `versionCode`、`versionName`、签名，并构建 AAB/APK。正式发布前确认 `com.mozhou.reader` 包名可用；应用权限默认只需要网络。
- **iOS**：在 Xcode 中设置 Team、Bundle Identifier、版本号与 App 图标，然后 Archive 上传 App Store Connect。PWA 使用的 `mz_session` Cookie 在 WKWebView 中依赖站点为 HTTPS；确保自定义域名证书有效。Apple 对「仅包装网站」的应用可能按 App Store Review Guidelines 4.2 拒审，若要正式上架，需要补充原生特性或采用离线资源方案。
- **Windows**：不需要 Capacitor。直接用 Edge / Chrome 的「安装应用」得到独立窗口与开始菜单入口即可；也可以按需用 WebView2 自行封装。
- **推送 / 应用角标 / 系统分享**：当前均未实现；原生壳默认只提供 WebView 容器。

## 安全与更新

使用远程 URL 的原生壳不会绕过网页端权限：登录、Cloud 同步、导入与标签都仍由 Node 服务端校验。原生壳发布后，网页更新通常只需重新部署云端站点；如果改动 Capacitor 配置或插件，需要重新执行 `npx cap sync` 并重新发版。
