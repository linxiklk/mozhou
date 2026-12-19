/* 墨舟官网静态交互：不依赖任何框架或第三方脚本。 */
(function () {
  'use strict';

  var config = window.MOZHOU_SITE || {};
  var reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var header = document.querySelector('.site-header');
  var navToggle = document.querySelector('[data-nav-toggle]');
  var nav = document.getElementById('site-nav');
  var toastEl = null;
  var toastTimer = 0;

  function $(selector, root) {
    return (root || document).querySelector(selector);
  }

  function $$(selector, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(selector));
  }

  function showToast(message) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'site-toast';
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = message;
    toastEl.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      toastEl.classList.remove('is-visible');
    }, 2200);
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '大小未知';
    if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
    if (bytes >= 1024) return Math.round(bytes / 1024) + ' KB';
    return bytes + ' B';
  }

  function isSafeHttpUrl(value) {
    if (typeof value !== 'string' || !value) return false;
    try {
      var url = new URL(value, window.location.href);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch (error) {
      return false;
    }
  }

  /* ------------------------------------------------------------------------
     静态配置：外部链接、仓库入口与下载地址
     ------------------------------------------------------------------------ */

  function applyConfig() {
    if (isSafeHttpUrl(config.webAppUrl)) {
      $$('[data-site-link="web-app"]').forEach(function (link) {
        link.href = config.webAppUrl;
      });
    }

    var repoUrl = typeof config.repoUrl === 'string' ? config.repoUrl.trim() : '';
    var hasRepo = isSafeHttpUrl(repoUrl);
    $$('[data-site-link="repo"]').forEach(function (link) {
      if (hasRepo) {
        link.href = repoUrl;
        link.hidden = false;
      } else {
        link.hidden = true;
      }
    });
    $$('[data-repo-pending]').forEach(function (note) {
      note.hidden = hasRepo;
    });

    var downloads = config.downloads || {};
    $$('[data-download]').forEach(function (link) {
      var key = link.getAttribute('data-download');
      var href = downloads[key];
      if (typeof href === 'string' && href) link.href = href;
    });
  }

  var downloadInfo = {};

  function paintDownloadError() {
    ['windows', 'source'].forEach(function (key) {
      $$('[data-size="' + key + '"]').forEach(function (node) {
        node.textContent = 'v' + (config.version || '0.2.0') + ' · 下载文件待生成';
      });
      $$('[data-copy-sha="' + key + '"]').forEach(function (button) {
        button.disabled = true;
        button.title = '下载清单尚未生成';
      });
    });
  }

  function loadDownloadInfo() {
    var manifestUrl = config.manifestUrl || 'downloads/manifest.json';
    fetch(manifestUrl, { cache: 'no-store' })
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.json();
      })
      .then(function (data) {
        var list = Array.isArray(data && data.downloads) ? data.downloads : [];
        list.forEach(function (item) {
          if (!item || !item.id) return;
          downloadInfo[item.id] = item;
          var version = data.version || config.version || '0.2.0';
          $$('[data-size="' + item.id + '"]').forEach(function (node) {
            node.textContent = 'v' + version + ' · ' + formatBytes(Number(item.size));
          });
          $$('[data-sha="' + item.id + '"]').forEach(function (node) {
            node.textContent = item.sha256 || '见 downloads/SHA256SUMS.txt';
          });
          $$('[data-copy-sha="' + item.id + '"]').forEach(function (button) {
            button.dataset.sha = item.sha256 || '';
            button.disabled = !item.sha256;
          });
          if (item.href && !(config.downloads && config.downloads[item.id])) {
            $$('[data-download="' + item.id + '"]').forEach(function (link) {
              link.href = item.href;
            });
          }
        });
      })
      .catch(function (error) {
        console.warn('[site] 下载清单读取失败：', error);
        paintDownloadError();
      });
  }

  function fallbackCopy(text) {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (error) {
      ok = false;
    }
    area.remove();
    return ok;
  }

  function copyChecksum(button) {
    var text = button.dataset.sha || (downloadInfo[button.getAttribute('data-copy-sha')] || {}).sha256 || '';
    if (!text) {
      showToast('校验值还没准备好，请稍后再试。');
      return;
    }
    var done = function () {
      showToast('SHA-256 已复制到剪贴板。');
      button.classList.add('is-copied');
      window.setTimeout(function () {
        button.classList.remove('is-copied');
      }, 1600);
    };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done).catch(function () {
        if (fallbackCopy(text)) done();
        else showToast('当前浏览器不允许自动复制，请手动选择校验值。');
      });
    } else if (fallbackCopy(text)) {
      done();
    } else {
      showToast('当前浏览器不允许自动复制，请手动选择校验值。');
    }
  }

  document.addEventListener('click', function (event) {
    var target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    var copyButton = target.closest('[data-copy-sha]');
    if (copyButton) {
      event.preventDefault();
      copyChecksum(copyButton);
      return;
    }
    var downloadLink = target.closest('[data-download]');
    if (downloadLink) {
      showToast('下载即将开始，请留意浏览器的下载栏。');
    }
  });

  /* ------------------------------------------------------------------------
     顶部导航
     ------------------------------------------------------------------------ */

  function setNav(open) {
    if (!header || !navToggle) return;
    header.classList.toggle('is-nav-open', open);
    navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    navToggle.setAttribute('aria-label', open ? '关闭导航菜单' : '打开导航菜单');
  }

  if (navToggle) {
    navToggle.addEventListener('click', function () {
      setNav(!header.classList.contains('is-nav-open'));
    });
  }

  if (nav) {
    nav.addEventListener('click', function (event) {
      var target = event.target instanceof Element ? event.target : null;
      if (target && target.closest('a')) setNav(false);
    });
  }

  document.addEventListener('click', function (event) {
    if (!header || !header.classList.contains('is-nav-open')) return;
    var target = event.target instanceof Element ? event.target : null;
    if (target && !target.closest('.site-header')) setNav(false);
  });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') setNav(false);
  });

  window.addEventListener('resize', function () {
    if (window.innerWidth > 960) setNav(false);
  });

  function onScroll() {
    if (!header) return;
    header.classList.toggle('is-scrolled', window.scrollY > 12);
  }

  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  /* ------------------------------------------------------------------------
     导航当前分区高亮
     ------------------------------------------------------------------------ */

  var navLinks = $$('#site-nav a[href^="#"]');
  var navSections = navLinks
    .map(function (link) {
      return document.querySelector(link.getAttribute('href'));
    })
    .filter(Boolean);

  if (navSections.length && 'IntersectionObserver' in window) {
    var navObserver = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          var id = '#' + entry.target.id;
          navLinks.forEach(function (link) {
            link.classList.toggle('is-current', link.getAttribute('href') === id);
          });
        });
      },
      { rootMargin: '-32% 0px -58% 0px', threshold: 0 }
    );
    navSections.forEach(function (section) {
      navObserver.observe(section);
    });
  }

  /* ------------------------------------------------------------------------
     进入视口时浮现
     ------------------------------------------------------------------------ */

  var revealElements = $$('.reveal');
  if (reduceMotion || !('IntersectionObserver' in window)) {
    revealElements.forEach(function (element) {
      element.classList.add('is-visible');
    });
  } else {
    revealElements.forEach(function (element) {
      var siblings = element.parentElement ? $$('.reveal', element.parentElement) : [];
      var order = Math.max(0, siblings.indexOf(element));
      element.style.setProperty('--reveal-delay', Math.min(order, 5) * 65 + 'ms');
    });
    var revealObserver = new IntersectionObserver(
      function (entries, observer) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        });
      },
      { threshold: 0.08, rootMargin: '0px 0px -6% 0px' }
    );
    revealElements.forEach(function (element) {
      if (element.getBoundingClientRect().top < window.innerHeight) {
        element.classList.add('is-visible');
      } else {
        revealObserver.observe(element);
      }
    });
  }

  /* ------------------------------------------------------------------------
     常见问题：一次只展开一条，阅读更安稳
     ------------------------------------------------------------------------ */

  var faqItems = $$('.faq-item');
  faqItems.forEach(function (item) {
    item.addEventListener('toggle', function () {
      if (!item.open) return;
      faqItems.forEach(function (other) {
        if (other !== item && other.open) other.open = false;
      });
    });
  });

  /* ------------------------------------------------------------------------
     页脚年份
     ------------------------------------------------------------------------ */

  var currentYear = new Date().getFullYear();
  $$('[data-year]').forEach(function (node) {
    node.textContent = String(currentYear);
  });

  applyConfig();
  loadDownloadInfo();
})();
