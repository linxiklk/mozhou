/*
 * 墨舟官网的静态配置。
 * 部署到 GitHub Pages、自有域名或对象存储后，只需要改这里：
 *   webAppUrl  —— 网页版应用的公开地址
 *   repoUrl    —— GitHub 仓库地址（留空时页脚显示「仓库待授权公开」）
 *   downloads  —— 下载文件地址；也可以改成完整的 https 链接
 */
window.MOZHOU_SITE = {
  version: '0.2.0',
  webAppUrl: 'http://127.0.0.1:4399/',
  repoUrl: 'https://github.com/linxiklk/mozhou',
  manifestUrl: 'downloads/manifest.json',
  downloads: {
    windows: 'downloads/mozhou-0.2.0-windows-x64.zip',
    source: 'downloads/mozhou-0.2.0-source.zip',
  },
};
