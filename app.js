/* ============================================================
   流放之盒 PoEB — 官网交互
   · 读取 config.json（仓库 / 镜像 / 直链）
   · 拉取 version.json（多镜像竞速，取最快可用的）
   · 移动端禁用下载，改为提示
   · 桌面端按当前选中的镜像改写下载链接
   ============================================================ */

(function () {
  'use strict';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  // ---------- 状态 ----------
  var cfg = null;
  var version = null;        // version.json 内容
  var mirrors = [];          // [{name, prefix}]
  var activeMirror = '';     // 当前选中的镜像前缀
  var isMobile = /Android|iPhone|iPad|iPod|Mobile|Windows Phone|HarmonyOS/i.test(navigator.userAgent)
                 || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));

  // ---------- 工具 ----------
  function fmtSize(bytes) {
    if (!bytes || bytes <= 0) return '';
    var mb = bytes / 1048576;
    return mb >= 1 ? mb.toFixed(1) + ' MB' : Math.round(bytes / 1024) + ' KB';
  }

  function fmtDate(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return iso;
    var p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  var toastTimer = null;
  function toast(msg) {
    var el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2400);
  }

  // ---------- 带超时的 fetch ----------
  function fetchWithTimeout(url, ms) {
    var ctrl = ('AbortController' in window) ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, ms || 8000);
    var opts = { cache: 'no-store' };
    if (ctrl) opts.signal = ctrl.signal;
    return fetch(url, opts).then(function (r) {
      clearTimeout(timer);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    }, function (e) {
      clearTimeout(timer);
      throw e;
    });
  }

  // ---------- 加载配置 ----------
  function loadConfig() {
    return fetchWithTimeout('config.json', 6000)
      .then(function (txt) { return JSON.parse(txt); })
      .then(function (c) { cfg = c; return c; })
      .catch(function () {
        // 配置读不到也要能显示页面，用内置兜底
        cfg = {
          appName: '流放之盒 PoEB',
          versionSource: '',
          releaseMirrors: ['https://gh-proxy.com/', 'https://hk.gh-proxy.com/', 'https://ghfast.top/', ''],
          directLinks: {}
        };
        return cfg;
      });
  }

  // ---------- 拉取版本元数据（多镜像竞速） ----------
  //
  // 与客户端同一套思路：并发请求多个源，谁先返回有效 JSON 用谁。
  // 官方 raw 在部分地区被墙，镜像可能返回错误页，所以必须校验内容结构。
  function loadVersion() {
    // 顺序很重要：
    //   ① 同目录 version.json —— 它就是站点仓库根部的数据源，同源请求最快，
    //      也不受任何 GitHub 镜像波动影响；
    //   ② 远端 raw 地址与镜像 —— 兜底（比如页面被单独复制到别处）；
    var urls = ['version.json'];
    if (cfg.versionSource) urls.push(cfg.versionSource);
    (cfg.versionSourceMirrors || []).forEach(function (u) { if (u) urls.push(u); });

    // 去重
    urls = urls.filter(function (u, i) { return urls.indexOf(u) === i; });
    if (!urls.length) return Promise.resolve(null);

    var settled = false;
    return new Promise(function (resolve) {
      var pending = urls.length;

      function done(v) {
        if (settled) return;
        settled = true;
        resolve(v);
      }

      urls.forEach(function (u) {
        fetchWithTimeout(u, 7000)
          .then(function (txt) {
            var j = JSON.parse(txt);
            // 结构校验：必须有 latest 或 versions，避免把错误页当数据
            if (!j || (!j.latest && !(j.versions && j.versions.length))) throw new Error('bad shape');
            done(j);
          })
          .catch(function () {
            if (--pending <= 0) done(null);
          });
      });

      // 兜底超时：所有源都卡住时不要让页面一直转圈
      setTimeout(function () { done(null); }, 9000);
    });
  }

  // ---------- 挑选当前平台的下载项 ----------
  function pickAssets(v) {
    if (!v) return null;

    // 结构：{ latest: { version, portable, setup, ... }, versions: [...] }
    // portable / setup 直接挂在 latest 上；兼容早期把两者放进 assets 的写法。
    var latest = v.latest;
    if (latest && (latest.portable || latest.setup || latest.assets)) return latest;

    if (v.versions && v.versions.length) {
      var top = v.versions[0];
      if (top && (top.portable || top.setup || top.assets)) return top;
    }
    return null;
  }

  // ---------- 根据镜像改写链接 ----------
  function buildUrl(asset) {
    if (!asset) return '#';
    // 直链优先（用户配了国内直链时，仍然给镜像选择器，这里只负责 GitHub 线路）
    var base = asset.url || '';
    if (!base) return '#';
    return activeMirror ? activeMirror + base : base;
  }

  // ---------- 渲染下载按钮 ----------
  function renderDownloads() {
    var wrap = $('#dlButtons');
    var loading = $('#dlLoading');
    var note = $('#dlVersion');
    var mirrorBar = $('#mirrorBar');
    var directBar = $('#directBar');
    var directLink = $('#directLink');

    var rel = pickAssets(version);
    if (!rel) {
      // 元数据拿不到：隐藏所有下载按钮，避免用户点到 href="#" 的空链接。
      // 只保留"前往发布页"的兜底入口。
      $$('[data-dl]').forEach(function (b) { b.hidden = true; });
      if (mirrorBar) mirrorBar.hidden = true;

      var repo = cfg && cfg.source
        ? 'https://github.com/' + cfg.source.owner + '/' + cfg.source.repo + '/releases'
        : null;

      if (loading) {
        loading.hidden = false;
        if (repo) {
          loading.innerHTML = '暂时无法获取版本信息，'
            + '<a href="' + repo + '" target="_blank" rel="noopener">前往发布页下载</a>';
        } else {
          loading.textContent = '暂时无法获取版本信息，请稍后重试。';
        }
      }
      renderChangelog(null);
      return;
    }

    if (loading) loading.hidden = true;

    var portable = rel.portable || (rel.assets && rel.assets.portable);
    var setup = rel.setup || (rel.assets && rel.assets.setup);

    var btnPortable = $('[data-dl="portable"]');
    var btnSetup = $('[data-dl="setup"]');

    if (portable && btnPortable) {
      btnPortable.hidden = false;
      var sizeP = fmtSize(portable.size);
      $('[data-meta="portable"]').textContent = '免安装 · 解压即用' + (sizeP ? ' · ' + sizeP : '');
    }
    if (setup && btnSetup) {
      btnSetup.hidden = false;
      var sizeS = fmtSize(setup.size);
      $('[data-meta="setup"]').textContent = '创建快捷方式 · 带卸载' + (sizeS ? ' · ' + sizeS : '');
    }

    // 只有一个资产时，让它占满宽度，避免右侧留白
    if (portable && !setup && btnPortable) btnPortable.classList.add('btn-primary');
    if (!portable && setup && btnSetup) {
      btnSetup.classList.remove('btn-ghost');
      btnSetup.classList.add('btn-primary');
    }

    if (note) note.textContent = 'v' + (rel.version || version.latest.version || '');

    // 镜像选择器
    if (mirrorBar && mirrors.length > 1) {
      mirrorBar.hidden = false;
      buildMirrorSelect(portable, setup);
    }

    // 直链
    var dl = cfg.directLinks || {};
    var direct = dl.portable || dl.setup;
    if (directBar && direct && directLink) {
      directBar.hidden = false;
      directLink.href = direct;
    }

    applyLinks(portable, setup);
    renderChangelog(version);
  }

  function applyLinks(portable, setup) {
    var bp = $('[data-dl="portable"]');
    var bs = $('[data-dl="setup"]');
    if (bp && portable) bp.href = buildUrl(portable);
    if (bs && setup) bs.href = buildUrl(setup);
  }

  function buildMirrorSelect(portable, setup) {
    var sel = $('#mirrorSelect');
    if (!sel) return;
    sel.innerHTML = '';

    mirrors.forEach(function (m, i) {
      var opt = document.createElement('option');
      opt.value = m.prefix;
      opt.textContent = m.name;
      sel.appendChild(opt);
    });

    sel.value = activeMirror;
    sel.onchange = function () {
      activeMirror = sel.value;
      applyLinks(portable, setup);
      updateMirrorHint();
      // 记住选择，下次访问沿用
      try { localStorage.setItem('poeb_mirror', activeMirror); } catch (e) { }
    };
    updateMirrorHint();
  }

  function updateMirrorHint() {
    var hint = $('#mirrorHint');
    if (!hint) return;
    if (!activeMirror) {
      hint.textContent = '（GitHub 官方直连）';
      hint.classList.remove('fast');
    } else {
      hint.textContent = '（国内镜像加速）';
      hint.classList.add('fast');
    }
  }

  // ---------- 更新日志 ----------
  function renderChangelog(v) {
    var list = $('#changelogList');
    if (!list) return;
    list.innerHTML = '';

    if (!v || !v.versions || !v.versions.length) {
      var li = document.createElement('li');
      li.className = 'cl-item cl-empty';
      li.textContent = '暂无更新记录。';
      list.appendChild(li);
      return;
    }

    v.versions.slice(0, 8).forEach(function (rel, idx) {
      var li = document.createElement('li');
      li.className = 'cl-item' + (idx === 0 ? ' cl-latest' : '');

      var head = document.createElement('div');
      head.className = 'cl-head';

      var ver = document.createElement('span');
      ver.className = 'cl-ver';
      ver.textContent = 'v' + rel.version;
      head.appendChild(ver);

      if (idx === 0) {
        var badge = document.createElement('span');
        badge.className = 'cl-badge';
        badge.textContent = '最新';
        head.appendChild(badge);
      }

      if (rel.publishedAt) {
        var date = document.createElement('span');
        date.className = 'cl-date';
        date.textContent = fmtDate(rel.publishedAt);
        head.appendChild(date);
      }

      li.appendChild(head);

      var body = document.createElement('p');
      body.className = 'cl-body';
      body.textContent = rel.notes || '（本次更新未填写说明）';
      li.appendChild(body);

      list.appendChild(li);
    });
  }

  // ---------- 移动端处理 ----------
  function handleMobile() {
    if (!isMobile) return;

    $('#dlButtons').hidden = true;
    var note = $('#dlNote');
    if (note) note.hidden = true;
    var mb = $('#mobileBlock');
    if (mb) mb.hidden = false;

    // 移动端的"获取"按钮滚动到这里而不是触发下载
    var cta = $('.nav-cta');
    if (cta) {
      cta.textContent = '下载';
      cta.addEventListener('click', function (e) {
        e.preventDefault();
        $('#download').scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }

    var copyBtn = $('#copyLink');
    if (copyBtn) {
      copyBtn.addEventListener('click', function () {
        var url = location.href;
        var ok = function () { toast('链接已复制，请发到电脑上打开'); };
        var fail = function () { toast('复制失败，请手动复制地址栏'); };

        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(url).then(ok, function () { legacyCopy(url) ? ok() : fail(); });
        } else {
          legacyCopy(url) ? ok() : fail();
        }
      });
    }
  }

  function legacyCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }

  // ---------- 导航滚动效果 ----------
  function bindNav() {
    var nav = $('#nav');
    var onScroll = function () {
      if (!nav) return;
      nav.classList.toggle('scrolled', window.scrollY > 8);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  // ---------- 桌面端下载点击：提示所选线路 ----------
  function bindDownloadClicks() {
    $$('[data-dl]').forEach(function (a) {
      a.addEventListener('click', function () {
        if (a.getAttribute('href') === '#') {
          toast('暂时无法获取下载地址，请稍后重试');
          return;
        }
        var name = a.getAttribute('data-dl') === 'setup' ? '安装版' : '绿色版';
        toast('正在下载' + name + (activeMirror ? '（国内镜像加速）' : '（GitHub 直连）'));
      });
    });
  }

  // ---------- 初始化 ----------
  function init() {
    bindNav();
    handleMobile();
    bindDownloadClicks();

    // 恢复上次选择的镜像
    try {
      var saved = localStorage.getItem('poeb_mirror');
      if (saved !== null) activeMirror = saved;
    } catch (e) { }

    loadConfig().then(function (c) {
      mirrors = (c.releaseMirrors || []).map(function (prefix, i) {
        var name = '线路 ' + (i + 1);
        if (!prefix) name = '官方直连';
        else {
          var host = prefix.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
          name = host;
        }
        return { name: name, prefix: prefix };
      });

      // 未保存过选择时，默认选第一个镜像（国内用户更大概率需要）
      if (activeMirror === '' ) {
        var saved = null;
        try { saved = localStorage.getItem('poeb_mirror'); } catch (e) { }
        if (saved === null && mirrors.length && mirrors[0].prefix) {
          activeMirror = mirrors[0].prefix;
        }
      }

      // 发布页链接
      var repoLink = $('#repoLink');
      if (repoLink && c.source) {
        repoLink.href = 'https://github.com/' + c.source.owner + '/' + c.source.repo + '/releases';
      }

      return loadVersion();
    }).then(function (v) {
      version = v;
      renderDownloads();
      // 移动端也要把版本号写进标题区，让用户知道看到的是哪一版
      if (isMobile && v && v.latest) {
        var mb = $('#mobileBlock');
        if (mb) {
          var t = document.createElement('p');
          t.className = 'mobile-text';
          t.style.marginBottom = '14px';
          t.style.color = 'var(--gold)';
          t.textContent = '最新版本 v' + v.latest.version;
          mb.insertBefore(t, mb.querySelector('.mobile-text'));
        }
      }
    }).catch(function () {
      var loading = $('#dlLoading');
      if (loading) loading.textContent = '页面初始化失败，请刷新重试。';
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
