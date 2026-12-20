/**
 * dsh-llamacpp 客户端半侧（P6：三栏 iOS 模型中心）。
 *
 * 结构（playbook C 分栏 + B 大圆角，spec: outputs/2026-11-04-llamacpp-ui-redesign/02-ui-spec-b-three-column.md）：
 *   sidebar.panellist 一枚图标（id `llamacpp`, order 22, label 本地模型）
 *   main 同 key 的面板：侧栏 8 视图 + 主区 + 右详情抽屉
 *
 * 纪律（playbook §1.1「UI 是壳」）：
 *   - 只 require('react') + fetch 本插件 8 条路由；无业务逻辑、无子进程、无文件 IO、无直接库访问。
 *   - 按钮能不能点、动作叫什么，全部来自宿主 payload.capabilities（readActions / menu / flags / 两个开关）；
 *     前端不自造策略，也不硬编码参数范围（编辑器的 min/max 由 --params-preview --json 给）。
 *   - 启动语义与服务端一致：start "" "<bat>" 新开控制台窗口，关窗口即停止 —— 所以没有「停止」按钮。
 *   - 参数写入：预检（--param-plan，不写）→ 一次性令牌 → 写入（--param-set，先备份）→ 应用更新重建。
 *
 * 约束：无 JSX / 无 import / 除 react 外不 require 任何模块 / 不用 process、document；
 * 颜色只走 --dsw-alias-* token 且每个都写回退值。
 */

window.__ModuleLoader__.load({
  id: '@kan-h/dsh-llamacpp',
  factory(require) {
    var module = { exports: {} };
    var exports = module.exports;
    var React = require('react');
    var h = React.createElement;

    // Upstream launcher warning prefix (Chinese); escaped so the i18n scan stays clean.
    var REDLINE_PREFIX = '\u005b\u7ea2\u7ebf\u005d';

    // ------------------------------------------------------------------ i18n (T07)
    var I18N = { lang: 'zh', dict: {}, ready: false, pref: 'auto' };
    var I18N_STORAGE_KEY = 'llamacpp.lang';

    /** Translate a stable key; `{name}` placeholders are filled from `vars`. */
    function t(key, vars) {
      var text = I18N.dict[key];
      if (text === undefined || text === null) return String(key);
      if (vars && typeof vars === 'object') {
        text = String(text).replace(/\{(\w+)\}/g, function (match, name) {
          return vars[name] === undefined || vars[name] === null ? match : String(vars[name]);
        });
      }
      return String(text);
    }

    /** System language: zh-* -> zh, en-* -> en, anything else falls back to zh. */
    function detectedLang() {
      var langs = [];
      try {
        if (typeof navigator !== 'undefined') {
          if (navigator.languages && navigator.languages.length) langs = Array.prototype.slice.call(navigator.languages);
          else if (navigator.language) langs = [navigator.language];
        }
      } catch (e) { /* ignore */ }
      for (var i = 0; i < langs.length; i += 1) {
        var tag = String(langs[i] || '').toLowerCase();
        if (tag.indexOf('zh') === 0) return 'zh';
        if (tag.indexOf('en') === 0) return 'en';
      }
      return 'zh';
    }

    function readLangPref() {
      try {
        if (typeof localStorage !== 'undefined' && localStorage) {
          var saved = localStorage.getItem(I18N_STORAGE_KEY);
          if (saved === 'auto' || saved === 'zh' || saved === 'en') return saved;
        }
      } catch (e) { /* ignore */ }
      return 'auto';
    }

    function writeLangPref(pref) {
      try { if (typeof localStorage !== 'undefined' && localStorage) localStorage.setItem(I18N_STORAGE_KEY, pref); } catch (e) { /* ignore */ }
    }

    function resolveLang(pref) {
      if (pref === 'zh' || pref === 'en') return pref;
      return detectedLang();
    }

    function fetchLocale(lang) {
      return apiGet('/api/dsh-llamacpp/setup/i18n/' + lang).then(function (body) {
        var strings = body && body.strings && typeof body.strings === 'object' ? body.strings : null;
        if (!strings || !Object.keys(strings).length) throw new Error('empty language pack: ' + lang);
        return { lang: lang, strings: strings };
      });
    }

    function loadI18n(pref) {
      var wanted = resolveLang(pref);
      var other = wanted === 'zh' ? 'en' : 'zh';
      return fetchLocale(wanted)
        .catch(function () { return fetchLocale(other); })
        .then(function (pack) {
          I18N.lang = pack.lang;
          I18N.dict = pack.strings;
          I18N.ready = true;
          I18N.pref = (pref === 'zh' || pref === 'en') ? pref : 'auto';
          return pack;
        });
    }

    // ------------------------------------------------------------------ tokens
    var C = {
      text: 'var(--dsw-alias-label-primary, inherit)',
      muted: 'var(--dsw-alias-label-secondary, inherit)',
      faint: 'var(--dsw-alias-label-tertiary, inherit)',
      line: 'var(--dsw-alias-border-l1, rgba(127,127,127,0.28))',
      line2: 'var(--dsw-alias-border-l2, rgba(127,127,127,0.4))',
      card: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.06))',
      base: 'var(--dsw-alias-bg-base, transparent)',
      brand: 'var(--dsw-alias-brand-primary, #2563eb)',
      ok: 'var(--dsw-alias-state-success-primary, #2f9e44)',
      warn: 'var(--dsw-alias-state-warn-primary, #b26a00)',
      bad: 'var(--dsw-alias-state-error-primary, #c92a2a)',
      idle: 'var(--dsw-alias-state-idle-primary, #8a8f98)',
      mono: 'var(--dsw-font-mono, ui-monospace, SFMono-Regular, Consolas, monospace)',
      // 半透明衬底（只做背景，前景仍用 token 色）
      brandSoft: 'rgba(37,99,235,0.10)',
      brandSoft2: 'rgba(37,99,235,0.06)',
      hover: 'rgba(127,127,127,0.08)',
      active: 'rgba(127,127,127,0.13)',
      fill: 'rgba(127,127,127,0.10)',
      glass: 'rgba(127,127,127,0.05)',
    };

    var NAV = [
      { id: 'overview', labelKey: 'k001', icon: 'gauge' },
      { id: 'setup', labelKey: 'k002', icon: 'play' },
      { id: 'services', labelKey: 'k003', icon: 'server' },
      { id: 'models', labelKey: 'k004', icon: 'cube' },
      { id: 'params', labelKey: 'k005', icon: 'sliders' },
      { id: 'ops', labelKey: 'k006', icon: 'terminal' },
      { id: 'docs', labelKey: 'k007', icon: 'file' },
      { id: 'logs', labelKey: 'k008', icon: 'list' },
      { id: 'settings', labelKey: 'k009', icon: 'gear' },
    ];

    // ------------------------------------------------------------------ styles
    var S = {
      root: { position: 'relative', display: 'flex', flexDirection: 'row', height: '100%', minHeight: 0, width: '100%', color: C.text, fontSize: 13, lineHeight: 1.6, overflow: 'hidden' },

      sidebar: { flex: '0 0 auto', width: 236, minWidth: 0, display: 'flex', flexDirection: 'column', borderRight: '1px solid ' + C.line, background: C.glass, backdropFilter: 'blur(18px) saturate(140%)' },
      sideScroll: { flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 2, padding: '10px 8px' },
      sideBottom: { flex: '0 0 auto', borderTop: '1px solid ' + C.line, padding: '10px 10px', display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0, overflow: 'hidden' },
      brand: { display: 'flex', alignItems: 'center', gap: 9, padding: '14px 14px 10px' },
      brandMark: { width: 28, height: 28, borderRadius: 9, background: C.brandSoft, display: 'flex', alignItems: 'center', justifyContent: 'center', color: C.brand, flex: '0 0 auto' },
      brandTitle: { fontSize: 14, fontWeight: 650, lineHeight: '18px' },
      brandSub: { fontSize: 11, color: C.faint, lineHeight: '14px' },
      navItem: { display: 'flex', alignItems: 'center', gap: 9, padding: '7px 9px', borderRadius: 9, cursor: 'pointer', color: C.text, border: '1px solid transparent', background: 'transparent', fontFamily: 'inherit', fontWeight: 400, textAlign: 'left', width: '100%' },
      navItemActive: { background: C.brandSoft, border: '1px solid ' + C.brandSoft, color: C.text, fontWeight: 600, boxShadow: 'inset 2px 0 0 ' + C.brand },
      navItemHover: { background: C.hover },
      navLabel: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      navCount: { fontSize: 11, color: C.faint, fontVariantNumeric: 'tabular-nums' },

      main: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', background: C.base },
      toolbar: { flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '10px 16px', borderBottom: '1px solid ' + C.line, background: C.glass },
      // 标题行统一 inline-flex + gap 8：让「?」与文字有呼吸，且垂直居中（纯 inline 做不到）。
      toolbarTitle: { fontSize: 16, fontWeight: 650, lineHeight: '22px', display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 },
      toolbarSub: { fontSize: 12, color: C.muted },
      spacer: { flex: 1, minWidth: 8 },
      body: { flex: 1, minHeight: 0, overflow: 'auto', padding: 18, display: 'flex', flexDirection: 'column', gap: 12 },

      card: { border: '1px solid ' + C.line, borderRadius: 16, background: C.card, padding: '13px 15px', display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 },
      cardFlat: { border: '1px solid ' + C.line, borderRadius: 14, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 },
      cardHead: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
      // 标题行用 inline-flex：让「?」紧跟在标题文字后面并垂直居中（纯 inline 做不到对齐）。
      cardTitle: { fontSize: 13, fontWeight: 650, lineHeight: '18px', display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 },
      tipWrap: { position: 'relative', display: 'inline-flex', flex: '0 0 auto' },
      cardNote: { fontSize: 12, color: C.muted },
      sectionGap: { display: 'flex', flexDirection: 'column', gap: 12 },

      grid2: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12, alignItems: 'start' },
      // 210px 会把单一服务的卡片压成窄条；260px 起才能在一行里排开「状态+端口+归属+操作」。
      grid3: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 },
      hero: { position: 'relative', border: '1px solid ' + C.line, borderRadius: 20, padding: '17px 19px', display: 'flex', flexDirection: 'column', gap: 10, overflow: 'hidden', background: 'linear-gradient(135deg, ' + C.brandSoft + ', ' + C.brandSoft2 + ' 55%, transparent)', boxShadow: '0 1px 2px rgba(0,0,0,0.04)' },
      heroTitle: { fontSize: 21, fontWeight: 660, lineHeight: '27px', wordBreak: 'break-word' },
      heroSub: { fontSize: 12, color: C.muted, wordBreak: 'break-word' },
      heroRow: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },

      rowSpace: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
      rowTight: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
      colGap: { display: 'flex', flexDirection: 'column', gap: 6 },

      kv: { display: 'grid', gridTemplateColumns: 'minmax(96px, auto) 1fr', columnGap: 12, rowGap: 4, alignItems: 'baseline' },
      key: { fontSize: 12, color: C.faint },
      val: { fontSize: 12, wordBreak: 'break-word', minWidth: 0 },

      table: { display: 'flex', flexDirection: 'column', border: '1px solid ' + C.line, borderRadius: 12, overflow: 'hidden' },
      tr: { display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', borderTop: '1px solid ' + C.line, minWidth: 0 },
      trHead: { borderTop: 'none', background: C.glass, fontSize: 11, color: C.faint, textTransform: 'uppercase', letterSpacing: '0.03em' },
      trClick: { cursor: 'pointer' },
      td: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 },
      tdWrap: { minWidth: 0, wordBreak: 'break-word', fontSize: 12 },

      btn: { fontFamily: 'inherit', fontWeight: 400, fontSize: 12, padding: '4px 11px', borderRadius: 10, lineHeight: '18px', border: '1px solid ' + C.line2, background: 'transparent', color: C.text, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' },
      btnPrimary: { border: '1px solid ' + C.brand, color: C.brand, background: C.brandSoft, fontWeight: 600 },
      btnDanger: { border: '1px solid ' + C.bad, color: C.bad, background: 'rgba(201,42,42,0.08)', fontWeight: 600 },
      btnGhost: { border: '1px solid transparent', color: C.muted },
      btnSmall: { padding: '2px 8px', fontSize: 11, borderRadius: 9, lineHeight: '16px' },
      btnDisabled: { opacity: 0.45, cursor: 'default', border: '1px solid ' + C.line, background: 'transparent', color: C.text },
      btnActive: { background: C.active },

      input: { fontFamily: 'inherit', fontWeight: 400, fontSize: 12, padding: '4px 8px', borderRadius: 8, border: '1px solid ' + C.line2, background: 'transparent', color: C.text, minWidth: 0, outline: 'none' },
      select: { fontFamily: 'inherit', fontWeight: 400, fontSize: 12, padding: '4px 8px', borderRadius: 8, border: '1px solid ' + C.line2, background: 'transparent', color: C.text, minWidth: 0 },

      // 徽标/chip/tag 都是 flex 子项：`whiteSpace:'nowrap'` 会让 min-width:auto 等于整段文字宽，
      // 容器撑不住就**画到外面**（2026-12-02 侧栏底部实测）。所以三者都必须允许收缩 + 裁剪。
      badge: { display: 'inline-flex', alignItems: 'center', gap: 6, border: '1px solid ' + C.line, borderRadius: 999, padding: '0 8px', fontSize: 11, lineHeight: '19px', color: C.muted, whiteSpace: 'nowrap', minWidth: 0, maxWidth: '100%', overflow: 'hidden' },
      dot: { width: 7, height: 7, borderRadius: 4, flex: '0 0 auto' },
      chip: { display: 'inline-flex', alignItems: 'center', gap: 5, border: '1px solid ' + C.line, borderRadius: 999, padding: '2px 9px', fontSize: 11, lineHeight: '18px', color: C.muted, background: 'transparent', cursor: 'pointer', whiteSpace: 'nowrap', minWidth: 0, maxWidth: '100%', overflow: 'hidden' },
      chipActive: { border: '1px solid ' + C.brand, color: C.brand, background: C.brandSoft, fontWeight: 600 },

      pre: { margin: 0, padding: '9px 11px', borderRadius: 9, background: C.fill, fontFamily: C.mono, fontSize: 11.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 420, overflow: 'auto' },
      mono: { fontFamily: C.mono, fontSize: 11.5 },
      link: { color: C.brand, textDecoration: 'none', fontSize: 12, cursor: 'pointer' },

      empty: { padding: '26px 14px', textAlign: 'center', color: C.muted },
      emptyTitle: { fontSize: 13, fontWeight: 600, color: C.text, marginBottom: 3 },
      divider: { height: 1, background: C.line, margin: '2px 0' },

      drawer: { flex: '0 0 auto', minWidth: 0, borderLeft: '1px solid ' + C.line, background: C.glass, backdropFilter: 'blur(18px) saturate(140%)', display: 'flex', flexDirection: 'column', overflow: 'hidden' },
      drawerOverlay: { position: 'absolute', top: 0, right: 0, bottom: 0, zIndex: 30, boxShadow: '-12px 0 28px rgba(0,0,0,0.18)', maxWidth: '88%' },
      drawerHead: { flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 8, padding: '11px 13px', borderBottom: '1px solid ' + C.line },
      drawerTitle: { flex: 1, minWidth: 0, fontSize: 13, fontWeight: 650, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      drawerBody: { flex: 1, minHeight: 0, overflow: 'auto', padding: '12px 13px', display: 'flex', flexDirection: 'column', gap: 10 },

      toastWrap: { position: 'absolute', left: '50%', bottom: 18, transform: 'translateX(-50%)', zIndex: 60, display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'center', pointerEvents: 'none', maxWidth: '90%' },
      toast: { border: '1px solid ' + C.line2, borderRadius: 10, padding: '7px 13px', fontSize: 12, background: C.card, color: C.text, boxShadow: '0 6px 22px rgba(0,0,0,0.18)', pointerEvents: 'auto', wordBreak: 'break-word' },

      sidebarToggle: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 28, height: 26, borderRadius: 8, border: '1px solid ' + C.line2, background: 'transparent', color: C.text, cursor: 'pointer' },
      overlayMask: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.28)', zIndex: 40 },
      scrollBox: { maxHeight: 320, overflow: 'auto' },
      listItem: { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 9px', borderRadius: 9, cursor: 'pointer', border: '1px solid transparent', minWidth: 0 },
      listItemActive: { background: C.brandSoft, border: '1px solid ' + C.brandSoft },
      listItemHover: { background: C.hover },
      ellipsis: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
      metric: { fontSize: 18, fontWeight: 650, lineHeight: '22px', fontVariantNumeric: 'tabular-nums' },
      metricLabel: { fontSize: 11, color: C.faint },
      tag: { fontSize: 10, lineHeight: '16px', padding: '0 6px', borderRadius: 6, border: '1px solid ' + C.line, color: C.muted, whiteSpace: 'nowrap', minWidth: 0, maxWidth: '100%', overflow: 'hidden' },
    };

    // ------------------------------------------------------------------ 基础工具
    var TONE_COLOR = { ok: C.ok, warn: C.warn, bad: C.bad, idle: C.idle, brand: C.brand };

    function badgeToneColor(tone) { return TONE_COLOR[tone] || C.idle; }

    /**
     * 四态浅底：只染背景，不动文字色。
     * 之前四态只有圆点颜色不同，ok/warn 在小尺寸下几乎分不清；加一层极淡底可一眼分辨，
     * 又不会在暗色主题下变成刺眼的色块（alpha 都在 0.10–0.14）。
     */
    var TONE_TINT = {
      ok: 'rgba(47,158,68,0.10)',
      warn: 'rgba(178,106,0,0.13)',
      bad: 'rgba(201,42,42,0.10)',
      brand: 'rgba(37,99,235,0.10)',
      idle: 'transparent',
    };

    function badgeToneTint(tone) { return TONE_TINT[tone] || 'transparent'; }

    function firstLine(text) {
      var raw = String(text === null || text === undefined ? '' : text);
      var line = raw.split('\n').filter(function (item) { return item.trim() !== ''; })[0] || raw;
      return line.trim();
    }

    function fmtBytes(bytes) {
      var n = Number(bytes);
      if (!isFinite(n) || n <= 0) return '0 B';
      if (n < 1024) return n + ' B';
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
      return (n / 1024 / 1024).toFixed(1) + ' MB';
    }

    function fmtMs(ms) {
      var n = Number(ms);
      if (!isFinite(n)) return '-';
      if (n < 1000) return n + ' ms';
      return (n / 1000).toFixed(n < 10000 ? 2 : 1) + ' s';
    }

    function fmtTime(iso) {
      if (!iso) return '-';
      try {
        var d = new Date(iso);
        if (isNaN(d.getTime())) return String(iso);
        function two(v) { return v < 10 ? '0' + v : String(v); }
        return two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds());
      } catch (error) { return String(iso); }
    }

    function str(value) { return value === null || value === undefined ? '' : String(value); }

    function truncate(text, n) {
      var raw = str(text);
      if (raw.length <= n) return raw;
      return raw.slice(0, n) + '…';
    }

    function sameOrigin(payload) { return payload || {}; }

    /** 把 CLI 文本按 `[1] xxx` / `== xxx ==` / `[OK]` 段标题切成可折叠块（保留纯文本回落）。 */
    function splitSections(text) {
      var raw = str(text);
      if (!raw) return [];
      var lines = raw.split(/\r?\n/);
      var blocks = [];
      var current = null;
      function push() { if (current && (current.lines.length || current.title !== t('k001'))) blocks.push(current); }
      for (var i = 0; i < lines.length; i += 1) {
        var line = lines[i];
        var m1 = /^\s*\[(\d+|[A-Za-z])\]\s+(\S.*)$/.exec(line);
        var m2 = /^\s*={2,}\s*([^=\s][^=]*?)\s*={2,}\s*$/.exec(line);
        if (m1) { push(); current = { title: m1[1] + ' · ' + m1[2].trim(), lines: [] }; continue; }
        if (m2) { push(); current = { title: m2[1].trim(), lines: [] }; continue; }
        if (!current) current = { title: t('k001'), lines: [] };
        current.lines.push(line);
      }
      push();
      return blocks.map(function (block) {
        return { title: block.title, text: block.lines.join('\n').replace(/^\n+|\n+$/g, '') };
      }).filter(function (block) { return block.text.length > 0 || block.title !== t('k001'); });
    }

    /** 从错误对象里拿"真实错误首行"。 */
    function errText(error) {
      if (!error) return t('k010');
      var message = error.message || error.error || String(error);
      return firstLine(message);
    }

    /** capabilities.readActions 可能是数组（宿主当前形状）或对象：统一成 id → spec。 */
    function readActionMap(capabilities) {
      var source = (capabilities && capabilities.readActions) || [];
      var map = {};
      if (Array.isArray(source)) {
        for (var i = 0; i < source.length; i += 1) {
          var item = source[i];
          if (item && item.id) map[item.id] = item;
        }
      } else if (source && typeof source === 'object') {
        for (var key in source) {
          if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
          var value = source[key] || {};
          map[key] = value.id ? value : Object.assign({}, value, { id: key });
        }
      }
      return map;
    }

    // ------------------------------------------------------------------ api
    function readEnvelope(res) {
      return res.json().catch(function () { return null; }).then(function (body) {
        return { status: res.status, body: body };
      });
    }

    function apiGet(url) {
      return fetch(url, { cache: 'no-store', headers: { accept: 'application/json', 'x-llamacpp-lang': I18N.lang } })
        .then(readEnvelope)
        .then(function (env) {
          if (env.status >= 400 || !env.body || env.body.ok === false) {
            var message = env.body && env.body.error ? env.body.error : ('HTTP ' + env.status);
            var failure = new Error(String(message));
            failure.status = env.status;
            failure.body = env.body;
            throw failure;
          }
          return env.body;
        });
    }

    function apiPost(url, payload) {
      return fetch(url, {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', 'x-dsh-llamacpp': '1', accept: 'application/json', 'x-llamacpp-lang': I18N.lang },
        body: JSON.stringify(payload || {}),
      }).then(readEnvelope);
    }

    /** POST 且把 HTTP 错误也读成 body（参数路由需要 code/hint）。 */
    function apiPostSoft(url, payload) {
      return apiPost(url, payload).then(function (env) {
        var body = env.body || {};
        if (body.ok === true) return body;
        var failure = new Error(String(body.error || ('HTTP ' + env.status)));
        failure.status = env.status;
        failure.body = body;
        throw failure;
      });
    }

    /** GET 但把 `ok:false` 也当数据返回（菜单/归属/路由管理这类"读不到也要给人话"的端点）。 */
    function apiGetSoft(url) {
      return fetch(url, { cache: 'no-store', headers: { accept: 'application/json', 'x-llamacpp-lang': I18N.lang } })
        .then(readEnvelope)
        .then(function (env) {
          var body = env.body;
          if (body && typeof body === 'object') return body;
          return { ok: false, error: 'HTTP ' + env.status };
        })
        .catch(function (error) { return { ok: false, error: errText(error) }; });
    }

    // ------------------------------------------------------------------ icons
    var ICON_PATHS = {
      gauge: ['M12 14l4-4', 'M4.5 17a8.5 8.5 0 1 1 15 0'],
      server: ['M4 5h16v5H4z', 'M4 14h16v5H4z', 'M7 7.5h.01', 'M7 16.5h.01'],
      cube: ['M12 3l8 4.5v9L12 21l-8-4.5v-9z', 'M12 12l8-4.5', 'M12 12L4 7.5', 'M12 12v9'],
      sliders: ['M4 7h10', 'M18 7h2', 'M4 17h4', 'M12 17h8', 'M14 5v4', 'M8 15v4'],
      terminal: ['M4 5h16v14H4z', 'M7 10l2.5 2.5L7 15', 'M12 15h5'],
      file: ['M6 3h8l4 4v14H6z', 'M13 3v5h5', 'M9 13h6', 'M9 17h4'],
      list: ['M8 6h12', 'M8 12h12', 'M8 18h12', 'M4 6h.01', 'M4 12h.01', 'M4 18h.01'],
      gear: ['M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z', 'M19 12a7 7 0 0 0-.1-1l2-1.5-2-3.4-2.3 1a7 7 0 0 0-1.7-1L14.5 3h-4l-.4 2.6a7 7 0 0 0-1.7 1l-2.3-1-2 3.4L6 10.5a7 7 0 0 0 0 1.9l-2 1.5 2 3.4 2.3-1a7 7 0 0 0 1.7 1l.4 2.6h4l.4-2.6a7 7 0 0 0 1.7-1l2.3 1 2-3.4-2-1.5a7 7 0 0 0 .1-.9z'],
      menu: ['M4 7h16', 'M4 12h16', 'M4 17h16'],
      close: ['M6 6l12 12', 'M18 6L6 18'],
      refresh: ['M20 11a8 8 0 1 0-2.3 6.3', 'M20 5v6h-6'],
      play: ['M8 5l11 7-11 7z'],
      external: ['M14 4h6v6', 'M20 4l-9 9', 'M18 13v6H5V6h6'],
      check: ['M5 12l4.5 4.5L19 7'],
      chevron: ['M9 6l6 6-6 6'],
      warn: ['M12 4l9 16H3z', 'M12 10v4', 'M12 17h.01'],
      info: ['M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z', 'M12 11v5', 'M12 8h.01'],
    };

    function Icon(props) {
      var size = (props && props.size) || 17;
      var name = (props && props.name) || 'cube';
      var paths = ICON_PATHS[name] || ICON_PATHS.cube;
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
        style: { flex: '0 0 auto', display: 'block' },
      }, paths.map(function (d, index) { return h('path', { key: 'p' + index, d: d }); }));
    }

    // ------------------------------------------------------------------ 基础件
    function Badge(props) {
      var color = badgeToneColor(props.tone);
      // 文字 span 必须自带省略：外层 minWidth:0 只解决"能收缩"，不解决"收起来之后怎么显示"。
      // 全文仍可悬停查看（title）。
      return h('span', {
        style: Object.assign({}, S.badge, { background: badgeToneTint(props.tone) }, props.style || {}),
        title: props.title || props.text,
      },
        h('span', { style: Object.assign({}, S.dot, { background: color }) }),
        h('span', { style: S.ellipsis }, props.text));
    }

    function Tag(props) {
      return h('span', { style: Object.assign({}, S.tag, props.style || {}) }, props.children || props.label);
    }

    function Btn(props) {
      var tone = props.tone || 'default';
      var base = Object.assign({}, S.btn);
      if (tone === 'primary') base = Object.assign(base, S.btnPrimary);
      else if (tone === 'danger') base = Object.assign(base, S.btnDanger);
      else if (tone === 'ghost') base = Object.assign(base, S.btnGhost);
      if (props.small) base = Object.assign(base, S.btnSmall);
      if (props.active) base = Object.assign(base, S.btnActive);
      var disabled = Boolean(props.disabled);
      if (disabled) base = Object.assign(base, S.btnDisabled);
      return h('button', {
        type: 'button',
        className: 'lm-btn',
        style: Object.assign(base, props.style || {}),
        onClick: disabled ? undefined : props.onClick,
        disabled: disabled,
        title: props.title || (disabled ? t('k011') : undefined),
      }, props.icon ? h(Icon, { name: props.icon, size: props.small ? 12 : 14 }) : null, props.label);
    }

    function Chip(props) {
      return h('button', {
        type: 'button',
        style: Object.assign({}, S.chip, props.active ? S.chipActive : {}, props.style || {}),
        onClick: props.onClick,
        title: props.title || props.label,
      }, props.label);
    }

    function Seg(props) {
      var options = props.options || [];
      return h('div', { style: { display: 'inline-flex', border: '1px solid ' + C.line, borderRadius: 9, overflow: 'hidden' } },
        options.map(function (option, index) {
          var active = option.value === props.value;
          return h('button', {
            key: 'seg' + index,
            type: 'button',
            onClick: function () { props.onChange(option.value); },
            style: {
              fontFamily: 'inherit', fontWeight: 400, fontSize: 11, padding: '3px 9px', lineHeight: '17px', border: 'none',
              borderLeft: index ? '1px solid ' + C.line : 'none', cursor: 'pointer',
              background: active ? C.brandSoft : 'transparent',
              color: active ? C.brand : C.muted,
              fontWeight: active ? 600 : 400,
            },
          }, option.label);
        }));
    }

    /**
     * 一次性注入的样式表。
     *
     * 为什么必须有它：面板此前 100% 内联样式，而内联 style 对象**表达不了** `:hover`、
     * `:focus-visible`、`@keyframes`、`@media`——也就是"悬停气泡 / 过渡动画"在纯内联方案下
     * 物理上做不到。这里只加「内联做不到的那几件事」，布局仍走内联，避免两套写法的泥潭。
     * 同类先例：dsh-writer 的 `dsh-writer-style`（同一个 bundle 契约内，允许注入 DOM）。
     *
     * 约定：所有类名 `lm-` 前缀；颜色只引 `--dsw-alias-*` 且**每个都带回退值**，
     * 防止宿主换主题时读到空值。`prefers-reduced-motion` 下全部降级为瞬时。
     */
    var LM_CSS = `
.lm-tipwrap{position:relative;display:inline-flex;flex:0 0 auto}
.lm-tipbtn{width:16px;height:16px;border-radius:50%;border:1px solid var(--dsw-alias-border-l2,rgba(60,60,67,.32));background:transparent;color:var(--dsw-alias-label-tertiary,#8e8e93);font-size:10px;line-height:1;cursor:help;display:grid;place-items:center;padding:0;font-family:inherit;transition:color 180ms cubic-bezier(.32,.72,0,1),border-color 180ms cubic-bezier(.32,.72,0,1),transform 180ms cubic-bezier(.32,.72,0,1)}
.lm-tipwrap:hover .lm-tipbtn,.lm-tipbtn:focus-visible{color:var(--dsw-alias-brand-primary,#007aff);border-color:var(--dsw-alias-brand-primary,#007aff);transform:scale(1.08)}
.lm-tipbtn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#007aff);outline-offset:2px}
/* The only floating layer: appended directly to document.body, so it has no ancestors
   and position:fixed is always viewport-relative. Keeping the bubble in place with fixed
   fails because any ancestor with animation/transform/backdrop-filter/filter/will-change
   becomes the containing block (measured). client.js can only require('react') and has no
   createPortal, so this is one body-level layer plus a hidden "text mirror" element. */
.lm-tip{position:fixed;z-index:9999;left:0;top:0;width:max-content;max-width:330px;padding:8px 10px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1,rgba(60,60,67,.18));background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1c1c1e);box-shadow:0 18px 48px -18px rgba(0,0,0,.32);font-size:11.5px;line-height:1.55;font-weight:400;opacity:0;visibility:hidden;transform:translateY(-4px) scale(.98);transform-origin:top center;transition:opacity 200ms cubic-bezier(.32,.72,0,1),transform 200ms cubic-bezier(.32,.72,0,1),visibility 0s linear 200ms;pointer-events:none;text-align:left;white-space:normal}
.lm-tip--show{opacity:1;visibility:visible;transform:none;transition-delay:40ms,40ms,0s}
.lm-tip--up{transform:translateY(4px) scale(.98);transform-origin:bottom center}
.lm-tip-src{display:none}
.lm-enter{animation:lm-enter 320ms cubic-bezier(.32,.72,0,1) both}
@keyframes lm-enter{from{opacity:0;transform:translateY(7px)}to{opacity:1;transform:none}}
.lm-card{transition:box-shadow 240ms cubic-bezier(.32,.72,0,1)}
.lm-card:hover{box-shadow:0 6px 20px -8px rgba(0,0,0,.18)}
.lm-btn{transition:background 180ms cubic-bezier(.32,.72,0,1),border-color 180ms cubic-bezier(.32,.72,0,1),transform 180ms cubic-bezier(.32,.72,0,1)}
.lm-btn:active:not([disabled]){transform:scale(.97)}
.lm-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#007aff);outline-offset:2px}
@media (prefers-reduced-motion: reduce){.lm-enter,.lm-card,.lm-btn,.lm-tip,.lm-tipbtn{animation-duration:.001ms !important;transition-duration:.001ms !important;scroll-behavior:auto !important}}
`;

    function ensureStyle() {
      try {
        if (document.getElementById('dsh-llamacpp-style')) return;
        var el = document.createElement('style');
        el.id = 'dsh-llamacpp-style';
        el.textContent = LM_CSS;
        document.head.appendChild(el);
      } catch (e) { /* 无 document 环境（测试/SSR）忽略 */ }
    }

    /**
     * 「?」说明气泡。
     *
     * 用途：把**静态解释**从常显文案收进气泡，让界面不再碎。
     * 禁止用途：错误修法 / 安全红线 / 预检 warnings / 空态指引 / 危险确认 /
     * 随值变化的警告 / 未生效状态 / 长任务运行态 —— 这些必须常显（见 PLAN-v3 §2.2）。
     *
     * 定位方案（两次踩坑后的结论）：
     * 1. 气泡留在原地用 absolute → 被 `.body{overflow:auto}` 裁剪（用户实测：被侧栏切断）。
     * 2. 改成 fixed 但仍留在原地 → 祖先若有 animation/backdrop-filter 会变成包含块，
     *    fixed 变成"相对祖先"，坐标被当容器内偏移 → 气泡满屏漂移（用户实测）。
     * 3. 现在：**一个 body 下的浮层**，正文用隐藏的 `.lm-tip-src` 作"文字镜子"。
     *    浮层父链只有 body，fixed 必然以视口为基准；坐标按触发器实时夹取，永不越界。
     */
    function ensureTipLayer() {
      ensureStyle();
      var el;
      try { el = document.getElementById('dsh-llamacpp-tip-layer'); } catch (e) { return null; }
      if (el) return el;
      try {
        el = document.createElement('div');
        el.id = 'dsh-llamacpp-tip-layer';
        el.className = 'lm-tip';
        el.setAttribute('role', 'tooltip');
        document.body.appendChild(el);
        // 滚动/改窗口：**只有仍然悬停或聚焦在同一个「?」上**才跟随重定位，否则收起。
        // 之前的写法只要 __owner 存在就 reposition，而 hide() 又不清理 owner →
        // 悬停过一次之后，任何滚动（侧栏、会话列表、整页）都会把气泡重新弹出来。
        var isHot = function (owner) {
          var wrap = owner && owner.parentElement;
          if (!wrap) return false;
          try { return wrap.matches(':hover') || wrap.matches(':focus-within'); } catch (e2) { return false; }
        };
        var follow = function () {
          var owner = el.__owner;
          if (!owner) return;
          if (!isHot(owner)) { el.__owner = null; el.classList.remove('lm-tip--show'); return; }
          if (typeof el.__reposition === 'function') el.__reposition();
        };
        window.addEventListener('scroll', follow, true);
        window.addEventListener('resize', follow);
        // 兜底：指针落到任何「?」容器之外就收起。
        // 覆盖 React 不会补发 mouseleave 的情况（切视图 / 切到 DSH 会话页 / 点左侧栏），
        // 否则固定定位的浮层会跟着页面跑、盖在别的界面上。
        window.addEventListener('pointerover', function (e) {
          var targetNode = e.target;
          var inside = false;
          try { inside = !!(targetNode && targetNode.closest && targetNode.closest('.lm-tipwrap')); } catch (e2) { inside = false; }
          if (!inside) { el.__owner = null; el.classList.remove('lm-tip--show'); }
        }, true);
      } catch (e) { return null; }
      return el;
    }

    function Tip(props) {
      var src = React.useRef(null);

      function show() {
        var layer = ensureTipLayer();
        var mirror = src.current;
        if (!layer || !mirror || !mirror.parentElement) return;
        layer.textContent = mirror.textContent || '';
        var r = mirror.parentElement.getBoundingClientRect();
        var vw = window.innerWidth || 1024;
        var vh = window.innerHeight || 768;
        var w = Math.min(layer.offsetWidth || 280, 330);
        var h = layer.offsetHeight || 64;
        // 水平：与触发器居中对齐后夹在 [12, vw-w-12]
        var left = r.left + r.width / 2 - w / 2;
        left = Math.max(12, Math.min(left, Math.max(12, vw - w - 12)));
        // 垂直：默认下方，放不下且上方有空间就翻面
        var below = r.bottom + 8;
        var flip = below + h > vh - 12 && r.top - h - 8 > 12;
        layer.classList.toggle('lm-tip--up', flip);
        layer.style.left = Math.round(left) + 'px';
        layer.style.top = Math.round(flip ? r.top - h - 8 : below) + 'px';
        // 浮层是全局共享的：记下"当前主人"，hide() 只允许主人自己收起，
        // 否则 A 的 mouseleave 可能把刚由 B 展开的气泡关掉（Copilot 指出的 major）。
        layer.__owner = mirror;
        layer.__reposition = show;
        layer.setAttribute('aria-hidden', 'false');
        // 键盘用户：把气泡和触发按钮关联起来，读屏才会念说明
        var btn = mirror.parentElement.querySelector('.lm-tipbtn');
        if (btn) btn.setAttribute('aria-describedby', 'dsh-llamacpp-tip-layer');
        layer.classList.add('lm-tip--show');
      }

      function hide() {
        try {
          var el = document.getElementById('dsh-llamacpp-tip-layer');
          if (!el) return;
          // 只有当前主人能收起（避免互相踩），但收起时**必须清掉 owner**：
          // 残留的 owner 会被 scroll/resize 的 follow 重新"复活"（实测 bug）。
          if (el.__owner === src.current) {
            el.__owner = null;
            el.classList.remove('lm-tip--show');
            el.setAttribute('aria-hidden', 'true');
          }
        } catch (e) { /* ignore */ }
      }

      // 组件卸载（切视图 / 切到 DSH 会话页）时 React 不会补发 mouseleave，
      // 必须自己收尾，否则固定定位的浮层会盖在别页面上。
      React.useEffect(function () {
        return function () {
          try {
            var el = document.getElementById('dsh-llamacpp-tip-layer');
            if (el) { el.__owner = null; el.classList.remove('lm-tip--show'); }
          } catch (e) { /* ignore */ }
        };
      }, []);

      return h('span', {
        className: 'lm-tipwrap',
        style: S.tipWrap,
        onMouseEnter: show,
        onMouseLeave: hide,
        onFocus: show,
        onBlur: hide,
      },
        h('button', {
          type: 'button',
          className: 'lm-tipbtn',
          'aria-label': props.label || t('k012'),
        }, '?'),
        h('span', { ref: src, className: 'lm-tip-src' }, props.children));
    }

    function Card(props) {
      ensureStyle();
      return h('section', { className: 'lm-card', style: Object.assign({}, S.card, props.style || {}) },
        (props.title || props.right)
          ? h('div', { style: S.cardHead },
            props.title ? h('div', { style: { flex: 1, minWidth: 0 } },
              h('div', { style: S.cardTitle },
                props.title,
                // tip = 静态解释 → 「?」；note = 必须常显的一行（安全/生效状态/运行态）
                props.tip ? h(Tip, { right: props.tipRight }, props.tip) : null),
              props.note ? h('div', { style: S.cardNote }, props.note) : null) : null,
            props.right || null)
          : null,
        props.children);
    }

    function KV(props) {
      var rows = (props.items || []).filter(Boolean);
      return h('div', { style: S.kv }, rows.map(function (item, index) {
        var value = item.value;
        var shown = value === null || value === undefined || value === ''
          ? '-' : (typeof value === 'object' ? JSON.stringify(value) : String(value));
        return [
          h('div', { key: 'k' + index, style: S.key }, item.label),
          h('div', { key: 'v' + index, style: S.val }, item.node || shown),
        ];
      }));
    }

    function Empty(props) {
      return h('div', { style: S.empty },
        h('div', { style: S.emptyTitle }, props.title || t('k013')),
        props.hint ? h('div', { style: { fontSize: 12 } }, props.hint) : null,
        props.children || null);
    }

    function ErrorCard(props) {
      var message = errText(props.message);
      return h('div', {
        style: { border: '1px solid ' + C.bad, borderLeft: '3px solid ' + C.bad, borderRadius: 14, padding: '11px 13px', display: 'flex', flexDirection: 'column', gap: 7, background: 'rgba(201,42,42,0.06)' },
      },
        h('div', { style: { fontSize: 13, fontWeight: 650, color: C.bad } }, props.title || t('k014')),
        props.detail ? h('div', { style: S.cardNote }, props.detail) : null,
        h('pre', { style: Object.assign({}, S.pre, { color: C.bad, maxHeight: 140 }) }, message),
        props.hint ? h('div', { style: S.cardNote }, props.hint) : null,
        props.onRetry ? h('div', null, h(Btn, {
          label: props.retryLabel || t('k015'),
          tone: props.retryTone || 'default',
          onClick: props.onRetry,
          small: true,
          title: props.retryTitle || '',
        })) : null);
    }

    function Table(props) {
      var columns = props.columns || [];
      var template = columns.map(function (column) { return column.flex ? column.flex + 'fr' : 'auto'; }).join(' ');
      function cellStyle(column) { return Object.assign({}, S.td, column && column.align === 'right' ? { textAlign: 'right' } : {}); }
      return h('div', { style: S.table },
        h('div', { style: Object.assign({}, S.tr, S.trHead, { display: 'grid', gridTemplateColumns: template }) },
          columns.map(function (column, index) {
            return h('div', { key: 'h' + index, style: Object.assign(cellStyle(column), { color: C.faint, fontSize: 11 }) }, column.label);
          })),
        (props.rows || []).length === 0
          ? h('div', { style: { padding: '14px 10px' } }, h(Empty, { title: props.emptyTitle || t('k016'), hint: props.emptyHint || '' }))
          : props.rows.map(function (row, rowIndex) {
            return h('div', {
              key: 'r' + rowIndex,
              onClick: row.onClick,
              title: row.title,
              style: Object.assign({}, S.tr, {
                display: 'grid',
                gridTemplateColumns: template,
                cursor: row.onClick ? 'pointer' : 'default',
                background: row.active ? C.brandSoft : row.tone === 'warn' ? 'rgba(178,106,0,0.06)' : 'transparent',
              }),
            }, (row.cells || []).map(function (cell, cellIndex) {
              var column = columns[cellIndex] || {};
              return h('div', { key: 'c' + cellIndex, style: cellStyle(column) }, cell);
            }));
          }));
    }

    function Field(props) {
      return h('label', { style: { display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 } },
        h('span', { style: { fontSize: 11, color: C.faint } }, props.label),
        props.children);
    }

    function TextInput(props) {
      return h('input', {
        type: props.type || 'text',
        value: props.value === null || props.value === undefined ? '' : props.value,
        placeholder: props.placeholder || '',
        min: props.min,
        max: props.max,
        onChange: function (event) { props.onChange(event.target.value); },
        onKeyDown: props.onEnter ? function (event) { if (event.key === 'Enter') props.onEnter(); } : undefined,
        style: Object.assign({}, S.input, props.style || {}),
        disabled: props.disabled,
      });
    }

    function Select(props) {
      return h('select', {
        value: props.value,
        onChange: function (event) { props.onChange(event.target.value); },
        style: Object.assign({}, S.select, props.style || {}),
        disabled: props.disabled,
      }, (props.options || []).map(function (option) {
        return h('option', { key: option.value, value: option.value }, option.label);
      }));
    }

    // ------------------------------------------------------------------ 视图兜底
    var BoundaryBase = React.Component || (function () { function Base(props) { this.props = props; this.state = {}; } return Base; }());
    class ErrorBoundary extends BoundaryBase {
      constructor(props) {
        super(props);
        this.state = { error: null };
      }
      componentDidCatch(error) {
        try { console.warn(t('k017'), error); } catch (east) { /* ignore */ }
      }
      render() {
        if (this.state && this.state.error) {
          return h(ErrorCard, {
            title: t('k018'),
            message: String((this.state.error && this.state.error.message) || this.state.error),
            detail: t('k019'),
          });
        }
        return this.props.children;
      }
    }

    function withBoundary(child) {
      return h(ErrorBoundary, null, child);
    }

    // ------------------------------------------------------------------ hooks
    /**
     * 量**面板容器**宽度，而不是窗口宽度。
     *
     * 为什么必须换：在 DSH 里，这个面板只占窗口的一部分（左侧还有 DSH 自己的导航/工作区，
     * 实测约 1165 CSS px / 窗口 1270）。原来用 window.innerWidth + 18vw，等于拿整窗去算：
     *   - 断点（1240/1060/760）会**偏晚触发** —— 面板已经挤了但 compact 还没开；
     *   - 侧栏 18vw 相对面板偏宽（19.7% vs 设计 18%）。
     * 独立预览页里"面板宽度 == 窗口宽度"，所以这个问题在预览里永远暴露不出来。
     *
     * 返回 [width, containerRef]，把 ref 挂到面板根节点上。
     * 没有 ResizeObserver 时退化为"窗口 resize 时重读 clientWidth"，保证不会卡死。
     */
    function useContainerWidth() {
      var initial = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1600;
      var state = React.useState(initial);
      var nodeRef = React.useRef(null);
      React.useEffect(function () {
        var node = nodeRef.current;
        if (!node) return undefined;
        var apply = function (w) { if (w > 0) state[1](Math.round(w)); };
        apply(node.clientWidth);
        if (typeof ResizeObserver === 'function') {
          var ro = new ResizeObserver(function (entries) {
            var e = entries && entries[0];
            apply((e && e.contentRect && e.contentRect.width) || node.clientWidth);
          });
          try { ro.observe(node); } catch (err) { /* ignore */ }
          return function () { try { ro.disconnect(); } catch (err) { /* ignore */ } };
        }
        // 退路：老环境没有 RO，至少在窗口尺寸变化时按容器实际宽度重算
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
        var onResize = function () { apply(node.clientWidth); };
        window.addEventListener('resize', onResize);
        return function () { window.removeEventListener('resize', onResize); };
      }, []);
      return [state[0], nodeRef];
    }

    function useTicker(active) {
      var state = React.useState(Date.now());
      React.useEffect(function () {
        if (!active) return undefined;
        var timer = setInterval(function () { state[1](Date.now()); }, 500);
        return function () { clearInterval(timer); };
      }, [active]);
      return state[0];
    }

    // ===== VIEWS =====

    /** 二阶确认按钮：第一次点只"上膛"，3 秒内再点才真的执行（防误触，不是安全边界）。 */
    function GuardBtn(props) {
      var app = props.app;
      var confirmKey = props.confirmKey || props.action;
      var armed = app.isArmed(confirmKey);
      var disabled = Boolean(props.disabled) || Boolean(app.running);
      return h(Btn, {
        label: armed ? (props.confirmLabel || t('k020')) : props.label,
        tone: armed ? 'danger' : (props.tone || 'default'),
        disabled: disabled,
        icon: props.icon,
        small: props.small,
        title: disabled ? props.title : (armed ? t('k021') + (props.label || '') : props.title),
        onClick: function () {
          if (armed) {
            app.clearConfirm();
            app.runAction(props.action, props.label || props.action, props.payload);
          } else {
            app.armConfirm(confirmKey);
          }
        },
      });
    }

    function Metric(props) {
      return h('div', { style: Object.assign({}, S.cardFlat, { gap: 2, flex: '1 1 120px' }) },
        h('div', { style: S.metric }, props.value),
        h('div', { style: S.metricLabel }, props.label));
    }

    function LoadingBlock(props) {
      return h(Empty, { title: t('k022'), hint: props && props.hint ? props.hint : t('k023') });
    }

    function ResultBlock(props) {
      var run = props.run;
      var rawState = React.useState(false);
      var raw = rawState[0];
      var setRaw = rawState[1];
      if (!run) {
        return h(Empty, {
          title: t('k024'),
          hint: t('k025'),
        });
      }
      if (run.running) {
        var elapsed = props.now && run.startedAt ? Math.max(0, props.now - run.startedAt) : 0;
        return h(Card, { title: run.label || run.action, note: t('k026') },
          h('div', { style: S.rowSpace },
            h(Badge, { tone: 'warn', text: t('k027') + (elapsed / 1000).toFixed(1) + ' s' }),
            h('span', { style: S.cardNote }, t('k028'))));
      }
      if (run.error) {
        return h(ErrorCard, {
          title: (run.label || run.action || t('k029')) + t('k030'),
          message: run.error,
          hint: run.hint || t('k031'),
        });
      }
      var result = run.result || {};
      if (result.type === 'launch') {
        return h(Card, { title: t('k032') + (result.target || ''), right: h(Badge, { tone: 'ok', text: t('k033') + (result.port || '-') }) },
          h('div', { style: S.cardNote }, result.note || ''),
          h('pre', { style: S.pre }, result.bat || ''));
      }
      if (result.type === 'open') {
        return h(Card, { title: t('k034') },
          h('div', { style: S.mono }, result.target || ''));
      }
      if (result.type === 'refused') {
        return h(ErrorCard, { title: t('k035'), message: result.error || t('k036'), hint: t('k037') });
      }
      var tone = result.timedOut ? 'bad' : result.exitCode === 0 ? 'ok' : 'warn';
      var sections = splitSections(result.text);
      var head = h('div', { style: S.rowSpace },
        h(Badge, { tone: tone, text: result.verdict || ('exit ' + result.exitCode) }),
        h('span', { style: S.cardNote }, t('k038') + fmtMs(result.elapsedMs) + ' · ' + str(result.charCount) + t('k039') + (result.truncated ? t('k040') : '')),
        h('span', { style: S.spacer }),
        h(Btn, { label: raw ? t('k041') : t('k042'), small: true, onClick: function () { setRaw(!raw); } }));
      var body;
      if (result.json && result.data) {
        body = h('pre', { style: S.pre }, JSON.stringify(result.data, null, 2));
      } else if (raw || sections.length <= 1) {
        body = h('pre', { style: S.pre }, result.text || t('k043'));
      } else {
        body = h('div', { style: S.colGap }, sections.map(function (block, index) {
          return h('details', { key: 'sec' + index, open: index === 0, style: { borderTop: '1px solid ' + C.line, paddingTop: 6 } },
            h('summary', { style: { cursor: 'pointer', fontSize: 12, color: C.muted } }, block.title + t('k044') + block.text.split('\n').length + t('k045')),
            h('pre', { style: S.pre }, block.text));
        }));
      }
      return h(Card, { title: result.title || t('k046'), right: h(Badge, { tone: tone, text: result.verdict || ('exit ' + result.exitCode) }) }, head, body);
    }

    // ---------------------------------------------------------------- drawer
    function DrawerService(props) {
      var app = props.app;
      var key = props.data.key;
      var status = app.status || {};
      var ports = status.ports || [];
      var item = null;
      for (var i = 0; i < ports.length; i += 1) if (ports[i].key === key) item = ports[i];
      if (!item) return h(Empty, { title: t('k047'), hint: t('k048') });
      var caps = app.caps();
      var owners = (app.owners && app.owners.owners) || [];
      var owner = null;
      for (var j = 0; j < owners.length; j += 1) if (owners[j].port === item.port) owner = owners[j];
      var menu = null;
      var targets = (app.launchMenu && app.launchMenu.targets) || [];
      for (var k = 0; k < targets.length; k += 1) if (targets[k].key === key) menu = targets[k];
      var routerData = app.routerData || null;
      var loadedId = routerData && routerData.loadedId;
      var stopAction = 'stop:' + key;
      var armed = app.isArmed(stopAction);
      var isRouter = key === 'router';
      var hasMenu = Boolean(menu && menu.entries && menu.entries.length);

      return h('div', { style: S.colGap },
        h('div', { style: S.rowTight },
          h(Badge, { tone: item.listening ? 'ok' : 'idle', text: item.listening ? t('k049') : t('k050') }),
          h(Tag, { label: t('k033') + (item.port === null ? '-' : item.port) }),
          hasMenu ? h(Tag, { label: t('k051') + menu.entries.length + t('k052') }) : null,
          isRouter ? h(Tag, { label: 'router' }) : null,
          // 原来是下面一段常显的「切换模型：到「服务」视图顶部…」→ 纯静态解释，收进「?」。
          isRouter ? h(Tip, null, t('k053')) : null),

        h(KV, { items: [
          { label: t('k003'), value: item.label },
          { label: t('k054'), value: item.bat },
          { label: t('k055'), value: item.listening ? t('k056') : (t('k057') + (item.error || 'closed')) },
          { label: t('k058'), value: owner && owner.pid ? ('pid ' + owner.pid + ' · ' + owner.name + (owner.verified ? t('k059') : t('k060'))) : t('k061') },
          isRouter ? { label: 'loaded', value: loadedId || t('k062') } : null,
        ].filter(Boolean) }),

        hasMenu
          ? h('div', { style: S.colGap },
            // 原来这里有两段常显说明（菜单编号含义 + 退出行为），都是静态机制解释 → 合成一个「?」。
            h('div', { style: S.cardTitle }, t('k063'),
              h(Tip, null, t('k064')
                + t('k065'))),
            h('div', { style: Object.assign({}, S.scrollBox, S.colGap, { maxHeight: 320 }) }, menu.entries.map(function (entry) {
              var busy = app.launchBusy === (key + ':' + entry.n);
              return h('div', { key: entry.n, style: Object.assign({}, S.cardFlat, { gap: 4 }) },
                h('div', { style: S.rowSpace },
                  h('span', { style: { fontSize: 11, color: C.faint, minWidth: 16 } }, String(entry.n)),
                  h('span', { style: { fontSize: 12, minWidth: 0, wordBreak: 'break-word', flex: 1 } }, entry.label),
                  h(Btn, {
                    label: busy ? t('k066') : t('k067'), small: true, tone: 'primary',
                    disabled: busy || !caps.allowLaunch,
                    title: caps.allowLaunch ? '' : t('k068'),
                    onClick: function () { app.launchChoiceAction(key, entry); },
                  })),
                entry.answers && entry.answers.length
                  ? h('div', { style: S.cardNote }, t('k069') + entry.answers.length + t('k070') + entry.answers.map(function (answer) { return answer === '' ? t('k071') : answer; }).join(' / '))
                  : null);
            }))
          )
          : null,
        h('div', { style: S.divider }),
        h('div', { style: S.rowTight },
          isRouter
            ? h(Btn, { label: t('k072'), tone: 'primary', icon: 'server', onClick: function () { app.closeDrawer(); app.setView('services'); } })
            : null,
          hasMenu
            ? h(Btn, { label: t('k073'), icon: 'terminal', disabled: !caps.allowLaunch, title: t('k074'), onClick: function () { app.runAction('launch:' + key, t('k075') + item.label); } })
            : h(GuardBtn, { app: app, action: 'launch:' + key, label: t('k076'), confirmLabel: t('k077'), tone: 'primary', icon: 'play', disabled: !caps.allowLaunch }),
          owner && owner.verified
            ? h(Btn, {
              label: armed ? t('k078') : t('k079'), tone: armed ? 'danger' : 'default',
              disabled: !caps.allowLaunch || app.stopBusy === key,
              title: t('k080') + owner.pid + t('k081'),
              onClick: function () {
                if (armed) { app.clearConfirm(); app.stopServiceAction(key); } else { app.armConfirm(stopAction); }
              },
            })
            : null,
          h(Btn, { label: t('k082'), icon: 'external', onClick: function () { app.runAction('open:webui:' + key, t('k082')); } }),
          h('a', { href: 'http://127.0.0.1:' + (item.port || 0) + '/', target: '_blank', rel: 'noreferrer', style: S.link }, t('k083'))),

        h('div', { style: S.cardNote }, !caps.allowLaunch
          ? t('k084')
          : (owner && owner.verified
            ? t('k085')
            : t('k086'))),
        h('div', { style: S.cardNote }, t('k087')));
    }

    function DrawerModel(props) {
      var app = props.app;
      var rel = props.data.rel;
      var models = (app.paramsData && app.paramsData.models) || [];
      var model = null;
      for (var i = 0; i < models.length; i += 1) if (models[i].rel === rel) model = models[i];
      if (!model) return h(Empty, { title: t('k088'), hint: t('k089') });
      var vram = model.vram;
      var vramText = vram ? (vram.headroomMib >= 0 ? t('k090') + vram.headroomMib + ' MiB' : t('k091') + (-vram.headroomMib) + ' MiB') : t('k092');
      var measured = model.measured || [];
      return h('div', { style: S.colGap },
        h('div', { style: S.rowTight },
          (model.tags || []).map(function (tag) { return h(Tag, { key: tag, label: tag }); }),
          vram ? h(Badge, { tone: vram.ok ? 'ok' : 'bad', text: vram.ok ? t('k093') : t('k094') }) : h(Badge, { tone: 'idle', text: t('k095') })),
        h('div', { style: S.cardNote }, model.note || t('k096')),
        h(KV, { items: [
          { label: t('k097'), value: model.rel },
          { label: t('k098'), value: model.id },
          { label: 'alias', value: (model.alias || []).join(' / ') },
          { label: t('k099'), value: model.ctxTrain ? model.ctxTrain + t('k044') + Math.round(model.ctxTrain / 1024) + t('k100') : t('k101') },
          { label: t('k102'), value: model.layers || t('k101') },
          { label: t('k103'), value: vram ? vram.estimateMib + t('k104') + vram.thresholdMib + t('k105') : t('k106') },
          { label: t('k107'), value: vramText },
          { label: t('k108'), value: model.tps ? model.tps + t('k109') + (model.tpsOrigin || '-') + t('k081') : t('k110') },
          { label: t('k111'), value: model.mtp && model.mtp.id ? model.mtp.id : t('k112') },
        ] }),
        h('div', { style: S.divider }),
        h('div', { style: S.cardTitle }, t('k113')),
        h('div', { style: S.colGap }, (model.tunables || []).map(function (tun) {
          return h('div', { key: tun.key, style: S.rowSpace },
            h('span', { style: { minWidth: 92, fontSize: 11, color: C.faint } }, tun.label),
            h('span', { style: { fontSize: 12, fontFamily: C.mono } }, tun.effective === null || tun.effective === undefined ? t('k114') : String(tun.effective)),
            tun.override ? h(Tag, { label: t('k115') }) : h(Tag, { label: t('k116') }));
        })),
        measured.length
          ? h('div', null,
            h('div', { style: S.cardTitle }, t('k117')),
            h('pre', { style: S.pre }, measured.map(function (m) { return 'n=' + m['n-cpu-moe'] + '  ' + m.tps + ' t/s'; }).join('\n')))
          : null,
        h('div', { style: S.rowSpace },
          h(Btn, { label: t('k118'), tone: 'primary', icon: 'sliders', onClick: function () { app.setSelectedModel(model.rel); app.setView('params'); app.closeDrawer(); } }),
          h(Btn, { label: t('k119'), onClick: function () { app.setView('models'); app.closeDrawer(); app.runAction('guide', t('k120')); } })));
    }

    function DrawerIni(props) {
      var state = React.useState({ loading: true, data: null, error: null });
      var value = state[0];
      var setValue = state[1];
      React.useEffect(function () {
        var alive = true;
        apiGet('/api/dsh-llamacpp/ini')
          .then(function (body) { if (alive) setValue({ loading: false, data: body, error: null }); })
          .catch(function (error) { if (alive) setValue({ loading: false, data: null, error: error }); });
        return function () { alive = false; };
      }, []);
      if (value.loading) return h(LoadingBlock, null);
      if (value.error) return h(ErrorCard, { title: t('k121'), message: value.error, hint: value.error.body && value.error.body.error ? value.error.body.error : null });
      var data = value.data || {};
      return h('div', { style: S.colGap },
        h(KV, { items: [
          { label: t('k122'), value: data.path },
          { label: t('k123'), value: fmtBytes(data.bytes) },
          { label: t('k124'), value: data.mtimeMs ? new Date(data.mtimeMs).toLocaleString() : '-' },
          { label: t('k125'), value: data.truncated ? t('k126') : t('k127') },
        ] }),
        h('div', { style: S.cardNote }, t('k128')),
        h('pre', { style: Object.assign({}, S.pre, { maxHeight: 520 }) }, data.text || t('k129')));
    }

    // ---------------------------------------------- 参数新鲜度（2026-12-06）
    /**
     * 「已保存」≠「已生效」：面板的参数表读 preset-overrides.json，Router 启动时
     * 只认 models-config.ini；写入后不重建时两边分叉，以前没有任何标记
     * （现场：面板显示 31、加载用 29）。这里只读 status.params，不触发任何写入。
     */
    function FreshnessBanner(props) {
      var app = props.app;
      var fresh = app.status && app.status.params;
      if (!fresh || fresh.stale !== true) return null;
      var caps = app.caps();
      var fmt = function (ms) { return ms ? new Date(ms).toLocaleString() : '-'; };
      var ovr = fmt(fresh.overrides && fresh.overrides.mtimeMs);
      var ini = fmt(fresh.ini && fresh.ini.mtimeMs);
      var routerUp = props.routerUp === true;
      return h(Card, {
        title: t('k130'),
        note: fresh.reason || t('k131'),
        right: h(Badge, { tone: 'bad', text: t('k132') }),
      },
        h(KV, { items: [
          { label: 'preset-overrides.json', value: ovr },
          { label: 'models-config.ini', value: ini },
          { label: 'Router', value: routerUp ? t('k133') : t('k134') },
        ] }),
        h('div', { style: S.rowSpace },
          h(GuardBtn, { app: app, action: 'apply', label: t('k135'), confirmLabel: t('k136'), tone: 'danger', disabled: !caps.allowLauncherWrites }),
          h(Btn, { label: t('k137'), icon: 'refresh', onClick: function () { app.setView('ops'); app.runAction('ini-diff', t('k137')); } }),
          h('span', { style: S.cardNote }, t('k138'))));
    }

    // ---------------------------------------------------------------- 概览
    function ViewOverview(props) {
      var app = props.app;
      var status = app.status;
      if (!status) {
        if (app.statusError) return h(ErrorCard, { title: t('k139'), message: app.statusError, hint: t('k140'), onRetry: app.refreshStatus });
        return h(LoadingBlock, null);
      }
      var caps = app.caps();
      var shim = status.shim || {};
      var routerData = app.routerData || null;
      // active = 真正会服务请求的模型：loaded 优先，其次 sleeping。
      // ⚠️ sleeping 不是"没加载"：进程还在、权重已释放，下一条请求会唤醒它。
      // 以前这里只看 loaded，于是休眠期概览会显示"还没加载模型"并劝人手动加载 —— 误导。
      var activeId = (shim.active && shim.active.id) || (routerData && routerData.activeId) || '';
      var activeState = shim.activeState || (routerData && routerData.activeState) || (activeId ? 'loaded' : null);
      var sleepingState = activeState === 'sleeping';
      var aliases = (shim.active && shim.active.aliases) || (shim.loaded && shim.loaded.aliases) || [];
      var router = status.router || {};
      var ports = status.ports || [];
      // 概览只呈现"可用目标"：已废弃的 4 个脚本不再算进分母（否则永远 1/5，像坏了 4 个）。
      var availablePorts = ports.filter(function (item) { return item.available !== false; });
      var deprecatedPorts = ports.filter(function (item) { return item.available === false; });
      var online = availablePorts.filter(function (item) { return item.listening; }).length;
      var portDenom = status.portsSummary ? status.portsSummary.available : availablePorts.length;
      var candidates = shim.candidates || [];
      var warnings = (status.warnings || []).filter(function (item) {
        // 已经有可用模型（含 sleeping）时，"没有任何模型驻留"这条提示就过期了。
        if (activeId && /\u6ca1\u6709\u4efb\u4f55\u6a21\u578b\u9a7b\u7559|\u6ca1\u6709 loaded \u6a21\u578b/.test(String(item))) return false;
        return true;
      });
      var tone = activeId ? (sleepingState ? 'warn' : 'ok') : router.health === 'ok' ? 'warn' : online > 0 ? 'warn' : 'idle';
      var badgeText = activeId
        ? (t('k141') + truncate(activeId, activeState === 'sleeping' ? 34 : 42) + (sleepingState ? t('k142') : ''))
        : router.health === 'ok' ? t('k143') : online > 0 ? t('k144') : t('k145');

      return h('div', { style: S.sectionGap },
        h('div', { style: S.hero },
          h('div', { style: S.heroRow },
            h(Badge, { tone: tone, text: badgeText }),
            h(Tag, { label: 'router /health ' + (router.health || '-') }),
            shim.reachable ? h(Tag, { label: t('k146') }) : h(Tag, { label: t('k147') }),
            h('span', { style: S.spacer }),
            h('span', { style: S.cardNote }, t('k148') + fmtTime(status.generatedAt))),
          h('div', { style: S.heroTitle }, activeId ? (truncate(activeId, 60) + (sleepingState ? t('k142') : '')) : t('k149')),
          // ⚠️ 这一条**故意不折进「?」**：它是随状态变化的操作指引（睡眠中 / 有模型 / 无模型三种文案），
          // 尤其"当前没有驻留模型"时，这句话就是告诉用户下一步点哪里。隐藏它 = 空态没有出路。
          // 依据 PLAN-v3 §2.4：随值/随状态变化 → 必须常显。
          h('div', { style: S.heroSub }, sleepingState
            ? t('k150')
            : activeId
              ? (t('k151') + (aliases.join(' / ') || t('k152')))
              : t('k153')),
          h('div', { style: S.rowSpace },
            h(Metric, { value: online + ' / ' + portDenom, label: t('k154') }),
            h(Metric, { value: candidates.length || 0, label: t('k155') }),
            h(Metric, { value: (app.paramsData && app.paramsData.models ? app.paramsData.models.length : '-'), label: t('k156') }),
            h(Metric, { value: caps.allowLaunch ? t('k157') : t('k158'), label: 'allowLaunch' }),
            h(Metric, { value: caps.allowLauncherWrites ? t('k157') : t('k158'), label: 'allowLauncherWrites' }))),

        h(FreshnessBanner, {
          app: app,
          // 只有 8082 在线才算"重建后还要重启"；别的端口（8080/8084/8086）不算。
          routerUp: ports.some(function (item) { return item.key === 'router' && item.listening; }),
        }),

        warnings.length
          ? h(Card, { title: t('k159') + warnings.length + t('k081'), tip: t('k160') },
            h('ul', { style: { margin: 0, paddingLeft: 18, color: C.warn, fontSize: 12 } },
              warnings.map(function (warning, index) { return h('li', { key: 'w' + index }, warning); })))
          : null,

        h(Card, { title: t('k161'), tip: t('k162') },
          h('div', { style: S.rowSpace },
            caps.allowLaunch
              ? h(GuardBtn, { app: app, action: 'launch:router', label: t('k163'), confirmLabel: t('k077'), tone: 'primary', icon: 'play' })
              : h(Btn, { label: t('k164'), disabled: true, title: 'allowLaunch=false' }),
            h(Btn, { label: t('k165'), icon: 'warn', onClick: function () { app.setView('ops'); app.runAction('diagnose', t('k165')); } }),
            h(Btn, { label: t('k166'), icon: 'refresh', onClick: function () { app.setView('ops'); app.runAction('check', t('k167')); } }),
            h(Btn, { label: t('k135'), tone: 'danger', disabled: !caps.allowLauncherWrites, title: caps.allowLauncherWrites ? t('k168') : t('k169'), onClick: function () { app.setView('ops'); app.armConfirm('apply'); } }),
            h('a', { href: 'http://127.0.0.1:8082/', target: '_blank', rel: 'noreferrer', style: S.link }, t('k170')))),

        h(Card, {
          title: t('k171'),
          note: t('k172'),
          right: h(Btn, { label: t('k173'), small: true, icon: 'server', onClick: function () { app.setView('services'); } }),
        },
          h('div', { style: S.grid3 }, availablePorts.map(function (item) {
            var isRouter = item.key === 'router';
            var hereId = isRouter ? activeId : '';
            var hereSleeping = isRouter && sleepingState;
            return h('div', {
              key: item.key,
              onClick: function () { app.openDrawer({ type: 'service', key: item.key }); },
              style: Object.assign({}, S.cardFlat, { cursor: 'pointer' }),
            },
              h('div', { style: S.rowTight },
                h('span', { style: Object.assign({}, S.dot, { background: badgeToneColor(item.listening ? 'ok' : 'idle') }) }),
                h('span', { style: { fontWeight: 600, fontSize: 12 } }, truncate(item.label, 22)),
                h('span', { style: S.spacer }),
                h('span', { style: S.mono }, item.port === null ? '-' : item.port)),
              h('div', { style: S.cardNote }, item.listening ? t('k049') : (t('k174') + (item.error || 'closed'))),
              hereId ? h('div', { style: { fontSize: 11, color: hereSleeping ? C.warn : C.ok } },
                (hereSleeping ? t('k175') : t('k176')) + truncate(hereId, 30)) : null);
          }))),

        h(Card, { title: t('k177'), note: status.dsh && status.dsh.note ? status.dsh.note : '' },
          h(KV, { items: [
            { label: 'provider', value: status.dsh && status.dsh.provider },
            { label: 'model', value: status.dsh && status.dsh.model },
            { label: 'baseURL', value: status.dsh && status.dsh.baseURL },
            { label: 'apiKeyEnv', value: status.dsh && status.dsh.apiKeyEnv },
            { label: 'router /health', value: router.health + t('k044') + router.source + t('k081') },
            { label: 'shim', value: shim.reachable ? (t('k178') + shim.url) : (t('k179') + (shim.error || 'unknown')) },
          ] })));
    }

    // ---------------------------------------------------------------- 服务
    function ViewServices(props) {
      var app = props.app;
      var status = app.status;
      if (!status) return app.statusError ? h(ErrorCard, { title: t('k180'), message: app.statusError, onRetry: app.refreshStatus }) : h(LoadingBlock, null);
      var caps = app.caps();
      var ports = status.ports || [];
      var shim = status.shim || {};
      var router = status.router || {};
      var routerData = app.routerData || null;
      var routerModels = (routerData && routerData.models) || [];
      // active = 会服务请求的那个：loaded 优先，其次 sleeping。sleeping 也算"有模型"。
      var activeId = (routerData && routerData.activeId) || (shim.active && shim.active.id) || (routerData && routerData.loadedId) || null;
      var activeState = (routerData && routerData.activeState) || shim.activeState || (activeId ? 'loaded' : null);
      var sleepingId = (routerData && routerData.sleepingId) || null;
      var loadedId = (routerData && routerData.loadedId) || null;
      var owners = (app.owners && app.owners.owners) || [];
      var menuTargets = {};
      ((app.launchMenu && app.launchMenu.targets) || []).forEach(function (target) { menuTargets[target.key] = target; });

      // 可用性口径统一来自宿主（collectStatus.portsSummary / 每行的 available）：
      // 启动器已收敛为只剩 8082，若按「配置的 5 个端口」算分母，会永远显示 1/5。
      // available === undefined 视为可用（兼容旧宿主载荷）。
      var summary = status.portsSummary || null;
      var availablePorts = ports.filter(function (item) { return item.available !== false; });
      var deprecatedPorts = ports.filter(function (item) { return item.available === false; });
      var onlineCount = availablePorts.filter(function (item) { return item.listening; }).length;
      var denom = summary ? summary.available : availablePorts.length;

      function portOfKey(key) {
        for (var i = 0; i < ports.length; i += 1) if (ports[i].key === key) return ports[i].port;
        return null;
      }
      function ownerOfKey(key) {
        var port = portOfKey(key);
        for (var i = 0; i < owners.length; i += 1) if (owners[i].port === port) return owners[i];
        return null;
      }

      var routerCard = h(Card, {
        title: t('k181'),
        note: (caps.router && caps.router.note) || t('k182'),
        right: h('div', { style: S.rowTight },
          activeId
            ? h(Tag, { label: (activeState === 'sleeping' ? t('k175') : t('k176')) + truncate(activeId, 28) })
            : h(Tag, { label: t('k183') }),
          h(Btn, { label: t('k184'), small: true, icon: 'sliders', title: t('k185'), onClick: function () { app.setView('params'); } }),
          h(Btn, { label: t('k186'), small: true, icon: 'refresh', onClick: function () { app.loadRouterModels(); app.refreshStatus(); } })),
      },
        app.routerError
          ? h(ErrorCard, {
            title: t('k187'),
            message: app.routerError,
            hint: (routerData && routerData.hint) || (t('k188') + ((caps.router && caps.router.keyEnv) || 'LOCAL_LLM_8082_API_KEY') + t('k189')),
            onRetry: app.loadRouterModels,
          })
          : (routerModels.length
            ? h('div', { style: S.colGap },
              h('div', { style: S.rowTight },
                h(Badge, { tone: router.health === 'ok' ? 'ok' : 'bad', text: '/health ' + (router.health || '-') }),
                h('span', { style: S.cardNote }, t('k190') + ((routerData && routerData.keySource) || 'none') + t('k191')),
                h('span', { style: S.spacer }),
                routerData && routerData.loadingId ? h(Badge, { tone: 'warn', text: t('k192') + truncate(routerData.loadingId, 30) }) : null),
              h(Table, {
                columns: [
                  { label: t('k193'), flex: 3 },
                  { label: t('k194'), flex: 0.7 },
                  { label: t('k195'), flex: 2 },
                  { label: t('k196'), flex: 1.9 },
                ],
                rows: routerModels.map(function (model) {
                  var busy = app.routerBusy === model.id;
                  var isLoaded = model.loaded === true || model.status === 'loaded';
                  var isSleeping = model.sleeping === true || model.status === 'sleeping';
                  var isLoading = model.loading === true || model.status === 'loading';
                  var isFailed = model.failed === true;
                  var isDownloading = model.downloading === true || model.status === 'downloading';
                  var canLoad = model.canLoad === true;
                  var canUnload = model.canUnload === true || isLoaded || isSleeping;
                  var disabled = busy || isLoading || !caps.allowLaunch;
                  var disabledTitle = caps.allowLaunch ? '' : t('k068');
                  var badge = isLoaded ? { tone: 'ok', text: t('k197') }
                    : isSleeping ? { tone: 'warn', text: t('k198') }
                      : isLoading ? { tone: 'warn', text: t('k199') }
                        : isFailed ? { tone: 'bad', text: t('k200') + (model.exitCode === null || model.exitCode === undefined ? '' : ' (' + model.exitCode + ')') }
                          : { tone: 'idle', text: isDownloading ? t('k201') : (model.status || t('k202')) };
                  // 操作列按状态严格区分：sleeping 永远没有「加载/切换」——
                  // /models/load 对 sleeping 必然 400 "model is already running"。
                  var actions = [];
                  if (isSleeping) {
                    actions.push(h(Btn, {
                      label: busy ? t('k203') : t('k204'), small: true, tone: 'primary', disabled: disabled,
                      title: disabledTitle || t('k205'),
                      onClick: function () { app.routerWakeAction(model.id); },
                    }));
                  }
                  if (canUnload && !isDownloading) {
                    actions.push(h(Btn, {
                      label: (busy || isLoading) ? t('k206') : t('k207'), small: true, disabled: disabled, title: disabledTitle,
                      onClick: function () { app.routerUnloadAction(model.id); },
                    }));
                  }
                  if (canLoad && !isSleeping && !isLoading) {
                    // ini 落后时，第一次点击只是"上膛"（3 秒内再点一次才真加载），
                    // 免得把"改了参数但没重建"直接变成一次旧配置加载。
                    var loadArmed = app.isArmed('router-load:' + model.id);
                    actions.push(h(Btn, {
                      label: loadArmed ? t('k208') : (isFailed ? t('k209') : t('k210')),
                      small: true, tone: loadArmed ? 'danger' : 'primary', disabled: disabled,
                      title: disabledTitle || (loadArmed
                        ? t('k211')
                        : t('k212')),
                      onClick: function () { app.routerLoadAction(model.id); },
                    }));
                  }
                  if (actions.length === 0) {
                    actions.push(h('span', { style: S.cardNote }, isLoading ? t('k206') : (isDownloading ? t('k213') : '—')));
                  }
                  return {
                    tone: isLoading ? 'warn' : isSleeping ? 'warn' : undefined,
                    cells: [
                      h('span', { style: { fontWeight: (isLoaded || isSleeping) ? 600 : 400, overflow: 'hidden', textOverflow: 'ellipsis' } }, model.id),
                      h(Badge, { tone: badge.tone, text: badge.text }),
                      h('span', { style: { fontSize: 11, color: C.faint, overflow: 'hidden', textOverflow: 'ellipsis' } }, (model.aliases || []).join(' / ') || '-'),
                      h('div', { style: S.rowTight }, actions),
                    ],
                  };
                }),
              }))
            : h(Empty, { title: t('k214'), hint: t('k215') })));

      return h('div', { style: S.sectionGap },
        caps.allowLaunch ? routerCard : h(Card, { title: t('k181'), note: t('k216') },
          divOrEmpty(routerModels.length, routerModels)),

        h(Card, {
          // 分母 = 可用目标（脚本存在），不是配置端口数：启动器收敛后只剩 8082。
          title: t('k217') + onlineCount + ' / ' + denom + t('k218'),
          tip: t('k219'),
          right: h('div', { style: S.rowTight },
            h(Btn, { label: app.ownersLoading ? t('k220') : t('k221'), small: true, icon: 'refresh', disabled: app.ownersLoading, onClick: app.loadOwners }),
            h('a', { href: 'http://127.0.0.1:8082/', target: '_blank', rel: 'noreferrer', style: S.link }, 'Web UI ↗')),
        },
          h(Table, {
            columns: [
              { label: t('k003'), flex: 2.2 },
              { label: t('k222'), flex: 0.5, align: 'right' },
              { label: t('k194'), flex: 0.8 },
              { label: t('k223'), flex: 2.4 },
              { label: t('k196'), flex: 3.1 },
            ],
            rows: availablePorts.map(function (item) {
              var canLaunch = Boolean(caps.allowLaunch);
              var menu = menuTargets[item.key];
              var owner = ownerOfKey(item.key);
              var stopAction = 'stop:' + item.key;
              var armed = app.isArmed(stopAction);
              var modelCell;
              if (item.key === 'router') {
                modelCell = activeId
                  ? h('span', { style: { fontSize: 11, color: activeState === 'sleeping' ? C.warn : undefined } },
                    (activeState === 'sleeping' ? t('k175') : t('k176')) + truncate(activeId, 34))
                  : h('span', { style: S.cardNote }, t('k224'));
              } else if (menu && menu.entries && menu.entries.length) {
                modelCell = h('span', { style: { fontSize: 11 } }, t('k051') + menu.entries.length + t('k225'));
              } else {
                modelCell = h('span', { style: S.cardNote }, t('k226'));
              }
              return {
                onClick: function () { app.openDrawer({ type: 'service', key: item.key }); },
                title: item.label + t('k227'),
                cells: [
                  h('span', { style: { fontWeight: 600 } }, item.label),
                  h('span', { style: S.mono }, item.port === null ? '-' : item.port),
                  h(Badge, { tone: item.listening ? 'ok' : 'idle', text: item.listening ? t('k049') : t('k050') }),
                  h('div', { style: { display: 'flex', flexDirection: 'column', minWidth: 0 } },
                    modelCell,
                    owner && owner.verified
                      ? h('span', { style: { fontSize: 10, color: C.faint } }, 'pid ' + owner.pid + ' · ' + owner.name)
                      : (item.listening ? h('span', { style: { fontSize: 10, color: C.warn } }, t('k228')) : null)),
                  h('div', { style: S.rowTight, onClick: function (event) { event.stopPropagation(); } },
                    menu && menu.entries && menu.entries.length
                      ? h(Btn, { label: t('k229'), small: true, tone: 'primary', disabled: !canLaunch, title: canLaunch ? '' : t('k068'), onClick: function () { app.openDrawer({ type: 'service', key: item.key }); } })
                      : h(GuardBtn, { app: app, action: 'launch:' + item.key, label: t('k230'), confirmLabel: t('k231'), tone: 'primary', small: true, disabled: !canLaunch, title: canLaunch ? '' : t('k232') }),
                    owner && owner.verified
                      ? h(Btn, { label: armed ? t('k078') : t('k233'), small: true, tone: armed ? 'danger' : 'default', disabled: !canLaunch || app.stopBusy === item.key, title: t('k080') + owner.pid + t('k081'), onClick: function () { if (armed) { app.clearConfirm(); app.stopServiceAction(item.key); } else { app.armConfirm(stopAction); } } })
                      : null,
                    h(Btn, { label: 'Web UI', small: true, onClick: function () { app.runAction('open:webui:' + item.key, t('k082')); }, icon: 'external' })),
                ],
              };
            }),
          })),

        // 已废弃目标单独成组，不混在「服务」表里，也不静默消失（用户要知道为什么少了 4 行）。
        deprecatedPorts.length
          ? h(Card, {
            title: t('k234') + deprecatedPorts.length + t('k081'),
            tip: t('k235'),
          },
            h('div', { style: S.colGap }, deprecatedPorts.map(function (item) {
              return h('div', { key: item.key, style: S.rowTight },
                h(Badge, { tone: 'idle', text: t('k236') }),
                h('span', { style: { fontSize: 12, fontWeight: 600 } }, item.label),
                h('span', { style: S.mono }, String(item.port === null ? '-' : item.port)),
                h('span', { style: Object.assign({}, S.ellipsis, { fontSize: 11, color: C.faint, maxWidth: 260 }), title: item.bat || '' },
                  item.bat || ''),
                h('span', { style: S.spacer }),
                h(Btn, { label: t('k230'), small: true, disabled: true, title: t('k237') }),
                h(Btn, { label: t('k229'), small: true, disabled: true, title: t('k238') }));
            })))
          : null,

        h('div', { style: S.grid2 },
          h(Card, { title: 'Router', note: router.note || '' },
            h(KV, { items: [
              { label: 'base', value: router.base },
              { label: '/health', value: router.health + t('k239') + (router.status || 0) + t('k081') },
              { label: 'error', value: router.error },
              { label: 'active', value: activeId ? (activeId + t('k044') + activeState + t('k081')) : t('k240') },
              { label: 'loaded', value: loadedId || t('k241') },
              { label: 'sleeping', value: sleepingId || t('k152') },
              { label: t('k242'), value: routerModels.length || (shim.candidates || []).length },
              { label: 'upstreamReachable', value: shim.reachable ? String(shim.upstreamReachable) : t('k147') },
              { label: 'probeError', value: shim.probeError },
            ] })),
          h(Card, { title: t('k243'), tip: t('k244') },
            h(KV, { items: [
              { label: 'shim', value: shim.reachable ? (t('k178') + shim.url) : (t('k179') + (shim.error || 'unknown')) },
              { label: 'policy', value: shim.policy || t('k245') },
              { label: 'activeState', value: shim.activeState || t('k245') },
              { label: 'active', value: shim.active && shim.active.id ? shim.active.id : t('k152') },
              { label: 'loaded', value: shim.loaded && shim.loaded.id ? shim.loaded.id : t('k152') },
              { label: 'sleeping', value: (shim.sleeping || []).map(function (item) { return item.id; }).join(' / ') || t('k152') },
              { label: t('k246'), value: (shim.candidates || []).length },
              { label: 'startupProbe.ok', value: shim.startupProbe ? String(shim.startupProbe.ok) : '-' },
              { label: 'keySource', value: shim.startupProbe ? shim.startupProbe.keySource : '-' },
              { label: t('k247'), value: shim.credentials ? (shim.credentials.waitMs + ' ms / ready ' + shim.credentials.readyAfterMs + ' ms') : '-' },
            ] }))));
    }

    /** allowLaunch=false 时的占位（复用 Empty，避免在 JSX 里塞条件）。 */
    function divOrEmpty(count, models) {
      if (count) {
        return h('div', { style: S.rowSpace }, models.map(function (model) {
          return h(Tag, { key: model.id, label: model.id + ' · ' + model.status });
        }));
      }
      return h(Empty, { title: t('k248'), hint: t('k249') });
    }

    // ---------------------------------------------------------------- 模型
    function ViewModels(props) {
      var app = props.app;
      var data = app.paramsData;
      var searchState = React.useState('');
      var search = searchState[0];
      var setSearch = searchState[1];
      var filterState = React.useState('all');
      var filter = filterState[0];
      var setFilter = filterState[1];
      var sortState = React.useState('vram');
      var sort = sortState[0];
      var setSort = sortState[1];

      if (app.paramsError) {
        return h(ErrorCard, { title: t('k250'), message: app.paramsError, hint: t('k251'), onRetry: app.loadParams });
      }
      if (!data) return h(LoadingBlock, { hint: t('k252') });

      var models = data.models || [];
      var criteria = data.criteria || {};
      function ctxOf(model) {
        var tunables = model.tunables || [];
        for (var i = 0; i < tunables.length; i += 1) if (tunables[i].key === 'ctx-size') return tunables[i].effective;
        return null;
      }
      function tunableOf(model, key) {
        var tunables = model.tunables || [];
        for (var i = 0; i < tunables.length; i += 1) if (tunables[i].key === key) return tunables[i];
        return null;
      }
      var filtered = models.filter(function (model) {
        var text = (model.id + ' ' + model.rel + ' ' + (model.note || '') + ' ' + (model.tags || []).join(' ')).toLowerCase();
        if (search && text.indexOf(search.toLowerCase()) < 0) return false;
        if (filter === 'all') return true;
        if (filter === 'over') return Boolean(model.vram && !model.vram.ok);
        if (filter === 'draft') return Boolean(model.mtp && model.mtp.id);
        return (model.tags || []).indexOf(filter) >= 0;
      });
      filtered = filtered.slice().sort(function (a, b) {
        if (sort === 'name') return String(a.id).localeCompare(String(b.id));
        if (sort === 'ctx') return (Number(ctxOf(b)) || 0) - (Number(ctxOf(a)) || 0);
        if (sort === 'vram') {
          var av = a.vram ? a.vram.headroomMib : -99999;
          var bv = b.vram ? b.vram.headroomMib : -99999;
          return bv - av;
        }
        if (sort === 'tps') return (b.tps || 0) - (a.tps || 0);
        return 0;
      });

      return h('div', { style: S.sectionGap },
        h('div', { style: S.rowSpace },
          h(TextInput, { value: search, onChange: setSearch, placeholder: t('k253'), style: { flex: '1 1 220px', maxWidth: 320 } }),
          [
            { id: 'all', label: t('k254') },
            { id: 'MoE', label: 'MoE' },
            { id: 'IMG', label: 'IMG' },
            { id: 'MTP', label: 'MTP' },
            { id: 'NoTools', label: 'NoTools' },
            { id: 'draft', label: t('k255') },
            { id: 'over', label: t('k256') },
          ].map(function (item) {
            return h(Chip, { key: item.id, label: item.label, active: filter === item.id, onClick: function () { setFilter(item.id); } });
          }),
          h('span', { style: S.spacer }),
          h(Select, {
            value: sort,
            onChange: setSort,
            options: [
              { value: 'vram', label: t('k257') },
              { value: 'ctx', label: t('k258') },
              { value: 'tps', label: t('k259') },
              { value: 'name', label: t('k260') },
            ],
          })),
        h(Card, {
          title: t('k261') + filtered.length + ' / ' + models.length + t('k081'),
          tip: t('k262'),
          right: h('div', { style: S.rowTight },
            h(Btn, { label: t('k119'), small: true, onClick: function () { app.runAction('guide', t('k120')); } }),
            h(Btn, { label: t('k186'), small: true, icon: 'refresh', onClick: function () { app.loadParams(true); } })),
        },
          h(Table, {
            columns: [
              { label: t('k004'), flex: 3 },
              { label: 'ctx', flex: 0.8, align: 'right' },
              { label: 'n', flex: 0.5, align: 'right' },
              { label: 'KV', flex: 0.8 },
              { label: 'batch', flex: 0.7, align: 'right' },
              { label: t('k107'), flex: 1.1, align: 'right' },
              { label: 't/s', flex: 0.7, align: 'right' },
              { label: t('k263'), flex: 1.2 },
            ],
            emptyTitle: t('k264'),
            emptyHint: t('k265'),
            rows: filtered.map(function (model) {
              var vram = model.vram;
              var vramTone = vram ? (vram.ok ? 'ok' : 'bad') : 'idle';
              var vramText = vram ? (vram.headroomMib >= 0 ? '+' + vram.headroomMib + ' MiB' : vram.headroomMib + ' MiB') : t('k266');
              var n = tunableOf(model, 'n-cpu-moe');
              var kv = tunableOf(model, 'cache-type-k');
              var batch = tunableOf(model, 'batch-size');
              return {
                onClick: function () { app.openDrawer({ type: 'model', rel: model.rel }); },
                title: model.id + t('k227'),
                tone: vram && !vram.ok ? 'warn' : undefined,
                cells: [
                  h('div', { style: { display: 'flex', flexDirection: 'column', minWidth: 0 } },
                    h('span', { style: { fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis' } }, model.id),
                    h('span', { style: { fontSize: 11, color: C.faint, overflow: 'hidden', textOverflow: 'ellipsis' } }, truncate(model.note || model.rel, 64))),
                  h('span', { style: S.mono }, ctxOf(model) === null ? '-' : ctxOf(model)),
                  h('span', { style: S.mono }, n && n.effective !== null && n.effective !== undefined ? n.effective : '-'),
                  h('span', { style: S.mono }, kv && kv.effective ? kv.effective : '-'),
                  h('span', { style: S.mono }, batch && batch.effective ? batch.effective : '-'),
                  h(Badge, { tone: vramTone, text: vramText }),
                  h('span', { style: S.mono }, model.tps ? model.tps : '-'),
                  h('div', { style: S.rowTight }, (model.tags || []).map(function (tag) { return h(Tag, { key: tag, label: tag }); })),
                ],
              };
            }),
          }),
          h('div', { style: S.cardNote }, t('k267') + (criteria.minTps || '-') + t('k268') + (criteria.minHeadroomMib ? (criteria.minHeadroomMib / 1024).toFixed(1) + ' GB' : '-') + t('k269'))),
        h(Card, { title: t('k270'), tip: t('k271') },
          (app.status && app.status.shim && app.status.shim.candidates && app.status.shim.candidates.length)
            ? h('div', { style: S.rowSpace }, app.status.shim.candidates.map(function (item) {
              return h(Tag, { key: item.id, label: item.id + (item.status === 'loaded' ? ' ●' : ''), style: item.status === 'loaded' ? { border: '1px solid ' + C.ok, color: C.ok } : {} });
            }))
            : h('div', { style: S.cardNote }, t('k272'))));
    }

    // ---------------------------------------------------------------- 参数
    // ------------------------------------------- Router 级参数（models-config.bat）
    /**
     * `--sleep-idle-seconds` 只能写在 models-config.bat（Router 的 CLI 参数优先级高于
     * ini 段）。这里只做三件事：展示、预检、两段式写入。
     * 校验/备份/字节级改写全在启动器（llama_hub.py --router-plan/--router-set）。
     * 注：`--load-mode` 已下沉到 preset 的 `[*]` 段，不在本卡片范围内。
     */
    function RouterKnobsCard(props) {
      var app = props.app;
      var caps = app.caps();
      var allowWrite = Boolean(caps.allowLauncherWrites);
      var dataState = React.useState(null);
      var data = dataState[0];
      var setData = dataState[1];
      var errState = React.useState(null);
      var loadError = errState[0];
      var setLoadError = errState[1];
      var loadingState = React.useState(true);
      var loading = loadingState[0];
      var setLoading = loadingState[1];
      var editState = React.useState({});
      var edits = editState[0];
      var setEdits = editState[1];
      var planState = React.useState(null);
      var plan = planState[0];
      var setPlan = planState[1];
      var busyState = React.useState(false);
      var busy = busyState[0];
      var setBusy = busyState[1];
      var doneState = React.useState(null);
      var done = doneState[0];
      var setDone = doneState[1];

      function load() {
        setLoading(true);
        apiGetSoft('/api/dsh-llamacpp/router-knob').then(function (body) {
          if (!body || body.ok !== true) {
            setLoadError((body && (body.error || body.code)) || t('k273'));
            setData(null);
          } else {
            setData(body);
            setLoadError(null);
          }
          setLoading(false);
        });
      }
      React.useEffect(function () { load(); }, []);

      function valueOf(knob) {
        if (Object.prototype.hasOwnProperty.call(edits, knob.key)) return edits[knob.key];
        return knob.value === null || knob.value === undefined ? '' : String(knob.value);
      }
      function setEdit(key, value) {
        var next = {};
        for (var k in edits) next[k] = edits[k];
        next[key] = value;
        setEdits(next);
        setPlan(null);
        setDone(null);
      }
      function preflight(knob) {
        setBusy(true);
        setDone(null);
        var value = String(valueOf(knob));
        apiPostSoft('/api/dsh-llamacpp/router-knob/plan', { key: knob.key, value: value })
          .then(function (body) {
            setPlan({
              key: knob.key, value: value, plan: body.plan, token: body.token,
              expiresAt: body.expiresAt, sha: body.batSha256, hint: body.hint, error: null,
            });
          })
          .catch(function (error) {
            setPlan({ key: knob.key, value: value, error: errText(error), body: error.body || null, plan: null });
          })
          .then(function () { setBusy(false); });
      }
      function write() {
        if (!plan || plan.error || !plan.token) return;
        setBusy(true);
        apiPostSoft('/api/dsh-llamacpp/router-knob/apply', {
          key: plan.key,
          value: plan.value,
          confirm: { token: plan.token, expiresAt: plan.expiresAt, sha: plan.sha },
        })
          .then(function (body) {
            setDone({ ok: true, body: body });
            setPlan(null);
            setEdits({});
            load();
          })
          .catch(function (error) {
            setDone({ ok: false, error: errText(error), body: error.body || null });
          })
          .then(function () { setBusy(false); });
      }

      if (loading && !data) return h(Card, { title: t('k274') }, h(LoadingBlock, { hint: t('k275') }));
      if (loadError) {
        return h(Card, { title: t('k274') },
          h(ErrorCard, {
            title: t('k273'),
            message: loadError,
            hint: t('k276'),
            onRetry: load,
          }));
      }
      var knobs = (data && data.knobs) || [];
      if (!knobs.length) {
        return h(Card, { title: t('k274') }, h(Empty, { title: t('k277'), hint: t('k278') }));
      }
      var planWarnings = (plan && plan.plan && plan.plan.warnings) || [];
      var planBody = (plan && plan.body) || null;
      var planErrorHint = (planBody && planBody.hint) || null;

      return h(Card, {
        title: t('k274'),
        note: (data.note || '') + (allowWrite ? '' : t('k279')),
        right: h(Btn, { label: loading ? t('k022') : t('k280'), small: true, icon: 'refresh', disabled: loading, onClick: load }),
      },
        h('div', { style: S.colGap },
          knobs.map(function (knob) {
            var value = valueOf(knob);
            var isChoice = String(knob.kind || '').indexOf('choice:') === 0;
            var options = isChoice ? knob.kind.slice(7).split(',') : [];
            var isSleepIdle = knob.key === 'sleep-idle-seconds';
            var numValue = Number(value);
            var warnText = null;
            if (isSleepIdle && value === '-1') warnText = t('k281');
            else if (isSleepIdle && value === '0') warnText = t('k282');
            else if (!isChoice && knob.key === 'load-mode' && value === 'mmap') warnText = t('k283');
            return h('div', { key: knob.key, style: Object.assign({}, S.cardFlat, { gap: 6 }) },
              h('div', { style: S.rowTight },
                h('span', { style: { fontWeight: 600, fontSize: 12 } }, knob.label || knob.key),
                h('span', { style: S.mono }, knob.key),
                h('span', { style: S.spacer }),
                h('span', { style: S.cardNote }, t('k284') + (knob.value === null ? t('k114') : knob.value))),
              h('div', { style: S.rowTight },
                isChoice
                  ? h(Seg, {
                    value: value,
                    options: options.map(function (option) { return { value: option, label: option }; }),
                    onChange: function (next) { setEdit(knob.key, next); },
                  })
                  : h(TextInput, {
                    type: 'number', value: value, disabled: busy, style: { maxWidth: 140 },
                    onChange: function (next) { setEdit(knob.key, next); },
                  }),
                isSleepIdle
                  ? h('span', { style: S.rowTight },
                    [['-1', t('k285')], ['900', '15min'], ['1800', '30min'], ['3600', '1h']].map(function (pair) {
                      var presetValue = pair[0];
                      return h(Btn, {
                        key: 'preset-' + presetValue, label: pair[1], small: true, disabled: busy,
                        tone: value === presetValue ? 'primary' : 'default',
                        onClick: function () { setEdit(knob.key, presetValue); },
                      });
                    }))
                  : null),
              warnText ? h('div', { style: { fontSize: 11, color: C.warn } }, '⚠ ' + warnText) : null,
              h('div', { style: { fontSize: 11, color: C.faint } }, knob.help || ''),
              h('div', { style: S.rowTight },
                h(Btn, {
                  label: busy ? t('k286') : t('k287'), small: true, disabled: busy,
                  onClick: function () { preflight(knob); },
                }),
                h(Btn, {
                  label: t('k288'), small: true, tone: 'danger',
                  disabled: busy || !allowWrite || !(plan && plan.key === knob.key && plan.token),
                  title: allowWrite ? t('k289') : t('k169'),
                  onClick: write,
                }),
                h('span', { style: S.cardNote }, t('k290'))));
          }),

          plan && plan.error
            ? h('div', { style: { fontSize: 12, color: C.bad } },
              t('k291') + plan.error + (planErrorHint ? t('k044') + planErrorHint + t('k081') : ''))
            : null,

          plan && plan.plan
            ? h('div', { style: Object.assign({}, S.cardFlat, { gap: 4 }) },
              h('div', { style: S.rowTight },
                h(Badge, { tone: plan.plan.changed ? 'warn' : 'idle', text: plan.plan.changed ? t('k292') : t('k293') }),
                h('span', { style: { fontSize: 12 } },
                  (plan.plan.label || plan.key) + t('k294') + (plan.plan.old === null ? t('k114') : plan.plan.old) + ' → ' + plan.plan.new)),
              planWarnings.length
                ? h('ul', { style: { margin: 0, paddingLeft: 18, color: C.warn, fontSize: 11 } },
                  planWarnings.map(function (warning, index) { return h('li', { key: 'pw' + index }, warning); }))
                : null,
              h('div', { style: { fontSize: 11, color: C.faint } },
                t('k295') + fmtTime(new Date(plan.expiresAt).toISOString()) + t('k296')))
            : null,

          done
            ? (done.ok
              ? h('div', { style: { fontSize: 12, color: C.ok } },
                (done.body && done.body.wrote ? t('k297') : t('k298'))
                + t('k299'),
                h(Btn, { label: t('k300'), small: true, onClick: function () { app.setView('services'); } }))
              : h('div', { style: { fontSize: 12, color: C.bad } },
                t('k301') + done.error + ((done.body && done.body.hint) ? t('k044') + done.body.hint + t('k081') : '')))
            : null));
    }

    function ViewParams(props) {
      var app = props.app;
      var data = app.paramsData;
      var selState = React.useState('');
      var sel = selState[0];
      var setSel = selState[1];
      var editState = React.useState({});
      var edits = editState[0];
      var setEdits = editState[1];
      var planState = React.useState(null);
      var plan = planState[0];
      var setPlan = planState[1];
      var busyState = React.useState(false);
      var busy = busyState[0];
      var setBusy = busyState[1];

      React.useEffect(function () { if (!data) app.loadParams(); }, []);
      React.useEffect(function () {
        if (!sel && data && data.models && data.models.length) setSel(app.selectedModel || data.models[0].rel);
      }, [data]);

      if (app.paramsError) return h(ErrorCard, { title: t('k302'), message: app.paramsError, onRetry: function () { app.loadParams(true); } });
      if (!data) return h(LoadingBlock, { hint: t('k303') });
      var models = data.models || [];
      var caps = app.caps();
      var allowWrite = Boolean(caps.allowLauncherWrites);
      var model = null;
      for (var i = 0; i < models.length; i += 1) if (models[i].rel === sel) model = models[i];
      if (!model && models.length) model = models[0];

      function resetFor(rel) {
        app.setSelectedModel(rel);
        setSel(rel);
        setEdits({});
        setPlan(null);
      }
      function valueOf(tunable) {
        if (Object.prototype.hasOwnProperty.call(edits, tunable.key)) return edits[tunable.key];
        return tunable.effective === null || tunable.effective === undefined ? '' : String(tunable.effective);
      }
      function setEdit(key, value) {
        var next = {};
        for (var k in edits) next[k] = edits[k];
        next[key] = value;
        setEdits(next);
        setPlan(null);
      }
      // 启动器的硬安全红线（MTP/np、MoE 卸载）：默认拒绝写入；只有显式「越线预检」才带 --allow-unsafe。
      var SAFETY_CODES = ['mtp_safety_conflict', 'parallel_mtp_conflict', 'moe_safety_conflict'];
      function isSafetyCode(code) { return SAFETY_CODES.indexOf(String(code || '')) >= 0; }
      function tunableByKey(key) {
        for (var i = 0; i < tunables.length; i += 1) if (tunables[i].key === key) return tunables[i];
        return null;
      }
      function preflight(tunable, unset, unsafe) {
        if (!model) return;
        setBusy(true);
        var value = unset ? '' : String(valueOf(tunable)).trim();
        var overLine = unsafe === true;
        apiPostSoft('/api/dsh-llamacpp/param/plan', {
          rel: model.rel, key: tunable.key, value: value, unset: Boolean(unset), unsafe: overLine,
        })
          .then(function (body) {
            setPlan({
              rel: model.rel, key: tunable.key, unset: Boolean(unset), value: body.plan.new,
              unsafe: body.unsafe === true || (body.plan && body.plan.unsafe === true),
              plan: body.plan, token: body.token, expiresAt: body.expiresAt, sha: body.overridesSha256, error: null,
            });
          })
          .catch(function (error) {
            setPlan({
              rel: model.rel, key: tunable.key, unset: Boolean(unset), unsafe: overLine,
              error: errText(error), body: error.body || null, plan: null,
            });
          })
          .then(function () { setBusy(false); });
      }
      function writePlan(withRebuild) {
        if (!plan || plan.error || !plan.token) return;
        setBusy(true);
        apiPostSoft('/api/dsh-llamacpp/param/apply', {
          rel: plan.rel, key: plan.key, value: plan.value, unset: plan.unset, unsafe: plan.unsafe === true,
          rebuild: withRebuild === true,
          confirm: { token: plan.token, expiresAt: plan.expiresAt, sha: plan.sha },
        })
          .then(function (body) {
            // 写入只落 preset-overrides.json；pendingRebuild 由宿主按 ini 新鲜度算好。
            // rebuild:true 时宿主还会顺手重建；成功 → applied:true，失败 → 已回滚（catch 分支）。
            var pending = body && body.pendingRebuild === true;
            var applied = body && body.applied === true;
            app.toast((plan.unset ? t('k304') : t('k305')) + plan.key
              + (applied ? t('k306') : t('k307'))
              + (pending ? t('k308') : ''),
            applied ? 'ok' : (pending ? 'warn' : 'ok'));
            var next = {};
            for (var k in edits) if (k !== plan.key) next[k] = edits[k];
            setEdits(next);
            setPlan(null);
            app.loadParams(true);
            if (app.refreshStatus) app.refreshStatus();
          })
          .catch(function (error) {
            var body = (error && error.body) || {};
            // 阶段 3：重建失败 = 已自动回滚。红字说清楚"参数没变"，并给出重建输出末尾。
            if (String(body.code || '').indexOf('rebuild_failed') === 0) {
              var rolledBack = body.rolledBack === true;
              var tail = body.rebuild && body.rebuild.tail ? String(body.rebuild.tail) : '';
              setPlan({
                rel: plan.rel, key: plan.key, unset: plan.unset, plan: plan.plan, token: null,
                phase: 'rebuild',
                error: (rolledBack
                  ? t('k309')
                  : t('k310'))
                  + '\n' + (body.error || errText(error))
                  + (tail ? t('k311') + tail : ''),
                hint: rolledBack
                  ? ((body.rollback && body.rollback.forensic)
                    ? t('k312') + String(body.rollback.forensic).split('\\').pop() + t('k313')
                    : (body.hint || null))
                  : t('k314'),
                body: body,
              });
              app.toast(rolledBack ? t('k315') : t('k316'), 'bad');
              if (app.refreshStatus) app.refreshStatus();
              return;
            }
            setPlan({
              rel: plan.rel, key: plan.key, unset: plan.unset, error: errText(error),
              body: body, plan: plan.plan, token: null, phase: 'write',
            });
            app.toast(t('k317') + errText(error), 'bad');
          })
          .then(function () { setBusy(false); });
      }

      var tunables = (model && model.tunables) || [];
      var vram = model && model.vram;
      return h('div', { style: S.sectionGap },
        // Router 级参数放在最前：它们是"空闲多久休眠 / 怎么加载权重"的总开关，
        // 影响下面每个模型的表现，所以先看见。
        h(RouterKnobsCard, { app: app }),
        h(FreshnessBanner, {
          app: app,
          routerUp: !!((app.status && app.status.ports) || []).some(function (item) { return item.key === 'router' && item.listening; }),
        }),
        h('div', { style: S.grid2 },
          h(Card, { title: t('k318') + models.length + t('k081'), tip: t('k319'), right: h(Btn, { label: t('k186'), small: true, icon: 'refresh', onClick: function () { app.loadParams(true); } }) },
            h('div', { style: Object.assign({}, S.scrollBox, { maxHeight: 520 }, S.colGap) }, models.map(function (item) {
              var active = model && item.rel === model.rel;
              return h('div', {
                key: item.rel,
                onClick: function () { resetFor(item.rel); },
                style: Object.assign({}, S.listItem, active ? S.listItemActive : {}),
              },
                h('div', { style: { display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 } },
                  h('span', { style: Object.assign({}, S.ellipsis, { fontSize: 12, fontWeight: active ? 600 : 400 }) }, item.id),
                  h('span', { style: Object.assign({}, S.ellipsis, { fontSize: 11, color: C.faint }) }, truncate(item.note || item.rel, 40))),
                item.vram ? h(Badge, { tone: item.vram.ok ? 'ok' : 'bad', text: item.vram.ok ? 'OK' : t('k256') }) : h(Badge, { tone: 'idle', text: t('k266') }));
            }))),

          model
            ? h(Card, {
              title: truncate(model.id, 44),
              note: model.note || '',
              right: h('div', { style: S.rowTight },
                vram ? h(Badge, { tone: vram.ok ? 'ok' : 'bad', text: vram.ok ? (t('k090') + vram.headroomMib + ' MiB') : (t('k091') + (-vram.headroomMib) + ' MiB') }) : h(Badge, { tone: 'idle', text: t('k095') }),
                model.tps ? h(Tag, { label: model.tps + ' t/s' }) : null),
            },
              h('div', { style: S.cardNote }, allowWrite
                ? t('k320')
                : t('k321')),
              tunables.length
                ? h('div', { style: S.colGap }, tunables.map(function (tunable) {
                  var current = tunable.effective;
                  var value = valueOf(tunable);
                  var changed = String(value) !== String(current === null || current === undefined ? '' : current);
                  var control;
                  if (tunable.kind === 'kv' || tunable.kind === 'choice') {
                    // 2026-12-20：choice 类（load-mode / lazy-mode）复用 Seg；
                    // 选项来自启动器下发的 options —— 校验规则的唯一真源在 llama_hub.py，
                    // 这里只渲染，不复制枚举。
                    var segOptions = tunable.kind === 'kv'
                      ? (tunable.kvOptions || [])
                      : (tunable.options || []);
                    control = h(Seg, {
                      options: segOptions.map(function (option) { return { value: option, label: option }; }),
                      value: value,
                      onChange: function (next) { setEdit(tunable.key, next); },
                    });
                  } else if (tunable.kind === 'str') {
                    // 2026-12-20：override-tensor 是自由格式（张量正则=设备），
                    // 合法性由启动器 --param-plan 校验，这里只给文本框 + 示例。
                    control = h(TextInput, {
                      type: 'text',
                      value: value,
                      placeholder: t('k683'),
                      onChange: function (next) { setEdit(tunable.key, next); },
                      style: { width: 240 },
                    });
                  } else {
                    control = h(TextInput, {
                      type: 'number',
                      value: value,
                      min: tunable.limits ? tunable.limits.min : undefined,
                      max: tunable.limits ? tunable.limits.max : undefined,
                      onChange: function (next) { setEdit(tunable.key, next); },
                      style: { width: 120 },
                    });
                  }
                  return h('div', { key: tunable.key, style: Object.assign({}, S.cardFlat, { gap: 6 }) },
                    h('div', { style: S.rowSpace },
                      h('span', { style: { fontSize: 12, fontWeight: 600, minWidth: 96 } }, tunable.label),
                      h('span', { style: S.mono }, tunable.key),
                      h('span', { style: S.spacer }),
                      tunable.override ? h(Tag, { label: t('k115') }) : h(Tag, { label: t('k116') })),
                    h('div', { style: S.rowSpace },
                      control,
                      h('span', { style: S.cardNote }, t('k322') + (current === null || current === undefined ? t('k114') : String(current))
                        + (tunable.limits
                          ? t('k323') + tunable.limits.min + '–' + tunable.limits.max
                          // 2026-12-20：choice 显示枚举（options 由启动器下发），
                          // str（override-tensor）显示格式示例；都不在客户端复制规则。
                          : (tunable.options && tunable.options.length
                            ? t('k324') + tunable.options.join(' / ')
                            : (tunable.kind === 'str'
                              ? t('k682')
                              : t('k324') + (tunable.kvOptions || []).join(' / '))))),
                      h('span', { style: S.spacer }),
                      h(Btn, { label: t('k287'), small: true, tone: changed ? 'primary' : 'default', disabled: busy, onClick: function () { preflight(tunable, false); } }),
                      tunable.override
                        ? h(Btn, { label: t('k325'), small: true, disabled: busy, onClick: function () { preflight(tunable, true); } })
                        : null));
                }))
                : h(Empty, { title: t('k326'), hint: t('k327') }),

              plan
                ? (plan.error
                  ? (plan.phase === 'rebuild'
                    ? h(ErrorCard, {
                      // 阶段 3：重建失败的专用红卡。回滚成功 = 参数没变（可以放心）；
                      // 回滚成功但"用原值重建"也失败 = 生成物状态未知（要核对）；
                      // 回滚失败 = 必须人工恢复（最坏情况，必须说得足够清楚）。
                      title: plan.body && plan.body.code === 'rebuild_failed_recovery_failed'
                        ? t('k328')
                        : (plan.body && plan.body.rolledBack === true
                          ? t('k329')
                          : t('k330')),
                      message: plan.error,
                      hint: plan.hint,
                    })
                    : h(ErrorCard, {
                      title: t('k331') + plan.key + t('k081'),
                      message: plan.error,
                      hint: plan.body && plan.body.hint ? plan.body.hint : null,
                      detail: isSafetyCode(plan.body && plan.body.code) && !plan.unsafe
                        ? t('k332')
                          + t('k333')
                        : null,
                      retryLabel: t('k015'),
                      retryTitle: t('k334'),
                      // 2026-12-06：删掉「越过红线，重新预检」那条路径。
                      // 启动器 _refuse() 现在只追加 warning、不再返回错误，所以 mtp_safety_conflict 这类
                      // code 永远不会出现，那个按钮是死 UI；带 --allow-unsafe 也已无行为差异。
                      // 红线改由「红色常显块 + 连点两次确认」承接（见下方写入按钮）。
                      onRetry: function () { preflight(tunableByKey(plan.key) || { key: plan.key }, plan.unset); },
                    }))
                  : h('div', { style: Object.assign({}, S.cardFlat, { border: '1px solid ' + C.brand, background: C.brandSoft2 }) },
                    h('div', { style: S.rowSpace },
                      h('span', { style: { fontWeight: 600 } }, t('k335') + plan.plan.label),
                      h(Badge, { tone: 'brand', text: plan.unset ? t('k325') : (String(plan.plan.old) + ' → ' + String(plan.plan.new)) }),
                      plan.unsafe || plan.plan.unsafe ? h(Badge, { tone: 'bad', text: t('k336') }) : null,
                      (plan.plan.warnings || []).some(function (w) { return String(w).indexOf(REDLINE_PREFIX) === 0; })
                        ? h(Badge, { tone: 'bad', text: t('k337') }) : null,
                      plan.plan.changed ? h(Tag, { label: t('k338') }) : h(Tag, { label: t('k339') })),
                    h(KV, { items: [
                      { label: t('k340'), value: plan.plan.unset ? (t('k341') + String(plan.plan.effective === null ? t('k114') : plan.plan.effective)) : String(plan.plan.new) },
                      { label: t('k103'), value: plan.plan.vram ? (plan.plan.vram.estimateMib + t('k342') + plan.plan.vram.headroomMib + ' MiB' + (plan.plan.vram.ok ? '' : t('k343'))) : t('k092') },
                      { label: t('k344'), value: plan.plan.idChange ? (plan.plan.idChange.old + ' → ' + plan.plan.idChange.new) : t('k345') },
                      { label: t('k346'), value: truncate(String(plan.token || ''), 16) + ' · ' + Math.max(0, Math.round((plan.expiresAt - Date.now()) / 1000)) + t('k347') },
                    ] }),
                    (plan.plan.warnings || []).length
                      ? h('div', {
                        style: (plan.plan.warnings || []).some(function (w) { return String(w).indexOf(REDLINE_PREFIX) === 0; })
                          // 红线：红色常显块 + 左侧色条。**不折叠、不进气泡**（PLAN-v3 §2.2）。
                          ? { border: '1px solid ' + C.bad, borderLeft: '3px solid ' + C.bad, borderRadius: 12, padding: '9px 11px', background: 'rgba(201,42,42,0.07)' }
                          : { margin: 0 },
                      },
                        (plan.plan.warnings || []).some(function (w) { return String(w).indexOf(REDLINE_PREFIX) === 0; })
                          ? h('div', { style: { fontSize: 12, fontWeight: 650, color: C.bad, marginBottom: 4 } },
                            t('k348'))
                          : null,
                        h('ul', {
                          style: {
                            margin: 0, paddingLeft: 18, fontSize: 12,
                            color: (plan.plan.warnings || []).some(function (w) { return String(w).indexOf(REDLINE_PREFIX) === 0; }) ? C.bad : C.warn,
                          },
                        }, plan.plan.warnings.map(function (warning, index) { return h('li', { key: 'w' + index }, warning); })))
                      : null,
                    h('div', { style: S.rowSpace },
                      h(Btn, {
                        // 含红线时必须连点两次（复用全局 armConfirm 上膛机制，3 秒窗口）：
                        // 启动器已不再拒绝红线写入，面板这层二次确认就是最后一道摩擦。
                        label: (plan.plan.warnings || []).some(function (w) { return String(w).indexOf(REDLINE_PREFIX) === 0; }) && !app.isArmed('param-write:' + plan.key)
                          ? t('k349')
                          : t('k350'),
                        tone: 'danger',
                        disabled: busy || !allowWrite,
                        title: allowWrite
                          ? ((plan.plan.warnings || []).some(function (w) { return String(w).indexOf(REDLINE_PREFIX) === 0; })
                            ? t('k351')
                            : t('k352'))
                          : t('k169'),
                        onClick: function () {
                          if ((plan.plan.warnings || []).some(function (w) { return String(w).indexOf(REDLINE_PREFIX) === 0; }) && !app.isArmed('param-write:' + plan.key)) {
                            app.armConfirm('param-write:' + plan.key);
                            return;
                          }
                          app.clearConfirm();
                          writePlan(true);
                        },
                      }),
                      h(Btn, {
                        label: t('k353'), small: true, disabled: busy || !allowWrite,
                        title: t('k354'),
                        onClick: function () { writePlan(false); },
                      }),
                      h(Btn, { label: t('k355'), onClick: function () { setPlan(null); } }),
                      h('span', { style: S.cardNote }, t('k356')))))
                : null)
            : h(Empty, { title: t('k357'), hint: t('k358') })),

        h('div', { style: S.grid2 },
          h(Card, { title: t('k359'), tip: t('k360') },
            Object.keys(data.global || {}).length
              ? h(KV, { items: Object.keys(data.global).map(function (key) { return { label: key, value: data.global[key] }; }) })
              : h(Empty, { title: t('k361'), hint: t('k362') })),
          h(Card, { title: t('k363'), note: t('k364') },
            h('div', { style: S.rowSpace },
              h(Btn, { label: t('k365'), icon: 'file', onClick: function () { app.openDrawer({ type: 'ini' }); } }),
              h(Btn, { label: t('k137'), icon: 'refresh', onClick: function () { app.setView('ops'); app.runAction('ini-diff', t('k137')); } }),
              h(GuardBtn, { app: app, action: 'apply', label: t('k135'), confirmLabel: t('k136'), tone: 'danger', disabled: !allowWrite })),
            h(KV, { items: [
              { label: 'overrides', value: data.overridesPath },
              { label: 'sha256', value: truncate(String(data.overridesSha256 || ''), 20) },
              { label: 'ini_path', value: data.overridesPath ? data.global.ini_path : '-' },
            ] }))));
    }

    // ---------------------------------------------------------------- 运维
    function ViewOps(props) {
      var app = props.app;
      var caps = app.caps();
      var run = app.run;
      var now = props.now;
      var readActions = readActionMap(caps);
      var order = ['diagnose', 'audit', 'ini-diff', 'audit-drafts', 'paths', 'params-preview', 'check', 'params-json'];
      var available = Object.keys(readActions);
      var reads = order.filter(function (id) { return available.indexOf(id) >= 0; })
        .concat(available.filter(function (id) { return order.indexOf(id) < 0; }));
      return h('div', { style: S.sectionGap },
        h(Card, { title: t('k366'), tip: t('k367') },
          h('div', { style: S.grid2 }, reads.map(function (id) {
            var spec = readActions[id] || {};
            var running = run && run.running && run.action === id;
            return h('div', { key: id, style: S.cardFlat },
              h('div', { style: S.rowSpace },
                h('span', { style: { fontWeight: 600, fontSize: 12 } }, spec.title || id),
                h('span', { style: S.spacer }),
                running ? h(Badge, { tone: 'warn', text: t('k368') + ((Math.max(0, now - (run.startedAt || now))) / 1000).toFixed(1) + ' s' }) : null,
                h(Btn, { label: running ? t('k369') : t('k370'), small: true, disabled: run && run.running, onClick: function () { app.runAction(id, spec.title || id); } })),
              h('div', { style: S.cardNote }, (spec.note || '') + (spec.args ? t('k371') + id + t('k081') : '')),
              h('div', { style: S.cardNote }, t('k372') + (spec.args && spec.args.length ? spec.args.join(' ') : ('--' + id))));
          }))),

        h('div', { style: S.grid2 },
          h(Card, { title: t('k373'), tip: t('k374') },
            h('div', { style: S.rowSpace },
              h(Btn, { label: t('k375'), icon: 'refresh', disabled: run && run.running, onClick: function () { app.runAction('check', t('k166')); } }),
              h(GuardBtn, { app: app, action: 'apply', label: t('k376'), confirmLabel: t('k136'), tone: 'danger', disabled: !caps.allowLauncherWrites, title: caps.allowLauncherWrites ? '' : t('k169') }),
              h(GuardBtn, { app: app, action: 'apply', confirmKey: 'apply-accept', payload: { acceptNew: true }, label: t('k680'), confirmLabel: t('k136'), tone: 'danger', disabled: !caps.allowLauncherWrites, title: caps.allowLauncherWrites ? t('k681') : t('k169') })),
            h('div', { style: S.cardNote }, t('k377'))),
          h(Card, { title: t('k378'), tip: t('k379') },
            h('div', { style: S.rowSpace },
              h(Btn, { label: t('k380'), icon: 'terminal', onClick: function () { app.runAction('open:menu', t('k380')); } }),
              h(Btn, { label: t('k381'), icon: 'file', onClick: function () { app.runAction('open:docs', t('k381')); } }),
              h(Btn, { label: 'MODELS.md', onClick: function () { app.runAction('open:models', t('k382')); } })),
            h('div', { style: S.cardNote }, t('k383')))),

        h(Card, { title: t('k384'), right: run && !run.running ? h(Btn, { label: t('k385'), small: true, onClick: app.clearRun }) : null },
          h(ResultBlock, { run: run, now: now })));
    }

    // ---------------------------------------------------------------- 文档
    function ViewDocs(props) {
      var app = props.app;
      var inventory = app.inventory;
      var docState = React.useState(null);
      var doc = docState[0];
      var setDoc = docState[1];
      var loadingState = React.useState(false);
      var loadingDoc = loadingState[0];
      var setLoadingDoc = loadingState[1];
      var status = app.status || {};
      var ports = status.ports || [];

      function openDoc(name) {
        setLoadingDoc(true);
        apiGet('/api/dsh-llamacpp/docs?name=' + encodeURIComponent(name))
          .then(function (body) { setDoc({ ok: true, name: body.name, text: body.text, bytes: body.bytes, truncated: body.truncated }); })
          .catch(function (error) { setDoc({ ok: false, name: name, error: errText(error) }); })
          .then(function () { setLoadingDoc(false); });
      }

      if (app.inventoryError) return h(ErrorCard, { title: t('k386'), message: app.inventoryError, hint: t('k387'), onRetry: app.loadInventory });
      if (!inventory) return h(LoadingBlock, { hint: t('k388') });
      var docs = inventory.docs || [];
      return h('div', { style: S.sectionGap },
        h(Card, { title: t('k389'), tip: t('k390'), right: h(Btn, { label: t('k186'), small: true, icon: 'refresh', onClick: app.refreshAll }) },
          h(Table, {
            columns: [{ label: t('k003'), flex: 2.2 }, { label: t('k222'), flex: 0.6, align: 'right' }, { label: t('k194'), flex: 0.8 }, { label: t('k391'), flex: 3 }],
            rows: ports.filter(function (item) { return item.available !== false; }).map(function (item) {
              var url = 'http://127.0.0.1:' + (item.port || 0) + '/';
              return {
                cells: [
                  h('span', { style: { fontWeight: 600 } }, item.label),
                  h('span', { style: S.mono }, item.port === null ? '-' : item.port),
                  h(Badge, { tone: item.listening ? 'ok' : 'idle', text: item.listening ? t('k049') : t('k050') }),
                  h('a', { href: url, target: '_blank', rel: 'noreferrer', style: S.link }, url),
                ],
              };
            }),
          })),

        h(Card, {
          title: t('k392') + docs.length + t('k393'),
          tip: t('k394'),
          right: h('div', { style: S.rowTight },
            h(Btn, { label: t('k381'), small: true, onClick: function () { app.runAction('open:docs', t('k381')); } }),
            h(Btn, { label: t('k382'), small: true, onClick: function () { app.runAction('open:models', t('k382')); } }),
            h(Btn, { label: t('k395'), small: true, onClick: function () { app.openDrawer({ type: 'ini' }); } })),
        },
          h('div', { style: S.grid2 },
            h('div', { style: S.colGap }, docs.map(function (item) {
              var active = doc && doc.name === item.name;
              return h('div', {
                key: item.name,
                onClick: item.viewable ? function () { openDoc(item.name); } : undefined,
                style: Object.assign({}, S.listItem, active ? S.listItemActive : {}, item.viewable ? {} : { opacity: 0.5, cursor: 'default' }),
              },
                h(Icon, { name: 'file', size: 14 }),
                h('div', { style: { display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 } },
                  h('span', { style: { fontSize: 12 } }, item.name),
                  h('span', { style: { fontSize: 11, color: C.faint } }, fmtBytes(item.bytes) + (item.viewable ? '' : t('k396')) )));
            })),
            h('div', { style: S.colGap },
              loadingDoc ? h(LoadingBlock, { hint: t('k397') }) : null,
              doc && doc.ok
                ? h('div', null,
                  h('div', { style: S.rowSpace },
                    h('span', { style: S.cardTitle }, doc.name),
                    h('span', { style: S.cardNote }, fmtBytes(doc.bytes) + (doc.truncated ? t('k040') : '')),
                    h('span', { style: S.spacer }),
                    h(Btn, { label: t('k398'), small: true, onClick: function () { setDoc(null); } })),
                  h('pre', { style: Object.assign({}, S.pre, { maxHeight: 460, marginTop: 6 }) }, doc.text || t('k129')))
                : doc && !doc.ok
                  ? h(ErrorCard, { title: t('k399') + doc.name, message: doc.error })
                  : h(Empty, { title: t('k400'), hint: t('k401') })))));
    }

    // ---------------------------------------------------------------- 日志
    function ViewLogs(props) {
      var app = props.app;
      var logs = app.logs;
      var selState = React.useState('plugin');
      var sel = selState[0];
      var setSel = selState[1];
      var autoState = React.useState(false);
      var auto = autoState[0];
      var setAuto = autoState[1];
      React.useEffect(function () {
        if (!auto) return undefined;
        var timer = setInterval(function () { app.loadLogs(); }, 5000);
        return function () { clearInterval(timer); };
      }, [auto]);
      if (!logs) return h(LoadingBlock, { hint: t('k402') });
      var files = logs.files || [];
      var current = null;
      for (var i = 0; i < files.length; i += 1) if (files[i].id === sel) current = files[i];
      if (!current && files.length) current = files[0];
      return h('div', { style: S.sectionGap },
        h(Card, {
          title: t('k403'),
          note: logs.configured === 0
            ? t('k404')
            : (t('k405') + logs.configured + t('k406')),
          right: h('div', { style: S.rowTight },
            h(Btn, { label: t('k186'), small: true, icon: 'refresh', onClick: app.loadLogs }),
            h(Chip, { label: auto ? t('k407') : t('k408'), active: auto, onClick: function () { setAuto(!auto); } })),
        },
          h('div', { style: S.rowSpace }, files.map(function (file) {
            return h(Chip, { key: file.id, label: file.label, active: current && current.id === file.id, onClick: function () { setSel(file.id); } });
          })),
          current
            ? (current.exists
              ? h('div', null,
                h('div', { style: Object.assign({}, S.rowSpace, { marginBottom: 6 }) },
                  h('span', { style: S.cardNote }, current.path),
                  h('span', { style: S.spacer }),
                  h('span', { style: S.cardNote }, current.lines.length + t('k409') + fmtBytes(current.bytes))),
                h('pre', { style: Object.assign({}, S.pre, { maxHeight: 520 }) }, current.lines.join('\n')))
              : h(Empty, { title: t('k410'), hint: (current.error || t('k411')) + t('k044') + current.path + t('k081') }))
            : h(Empty, { title: t('k412'), hint: t('k413') })));
    }

    // ---------------------------------------------------------------- 设置
    function ViewSettings(props) {
      var app = props.app;
      var caps = app.caps();
      var status = app.status || {};
      var launcher = status.launcher || {};
      var checkState = React.useState(null);
      var checks = checkState[0];
      var setChecks = checkState[1];
      var runningState = React.useState(false);
      var running = runningState[0];
      var setRunning = runningState[1];
      var modeState = React.useState('panel');
      var mode = modeState[0];
      var setMode = modeState[1];

      function runSelfCheck() {
        setRunning(true);
        setChecks(null);
        app.checkRoutes().then(function (results) { setChecks(results); }).then(function () { setRunning(false); });
      }
      var notes = caps.capabilityNotes || [];
      var menu = caps.menu || [];
      var flags = caps.flags || [];
      var filteredFlags = flags.filter(function (flag) {
        if (mode === 'all') return true;
        if (mode === 'panel') return flag.mode === 'panel';
        if (mode === 'menu') return flag.mode === 'menu';
        if (mode === 'disabled') return flag.mode === 'disabled';
        return true;
      });
      return h('div', { style: S.sectionGap },
        h('div', { style: S.grid3 }, [
          { key: 'allowLaunch', on: caps.allowLaunch },
          { key: 'allowLauncherWrites', on: caps.allowLauncherWrites },
          { key: 'allowParamWrites', on: Boolean(caps.paramWrites) },
        ].map(function (item) {
          var note = null;
          for (var i = 0; i < notes.length; i += 1) if (notes[i].key === item.key) note = notes[i];
          return h(Card, { key: item.key, title: (note && note.title) || item.key, right: h(Badge, { tone: item.on ? 'ok' : 'idle', text: item.on ? t('k414') : t('k415') }) },
            h('div', { style: S.cardNote }, note ? note.effect : ''),
            h('div', { style: S.cardNote }, t('k416') + (note ? note.how : '-')));
        })),

        h(Card, { title: t('k676') }, h('div', { style: S.rowTight }, [
          { id: 'auto', label: t('k677') },
          { id: 'zh', label: t('k678') },
          { id: 'en', label: t('k679') },
        ].map(function (item) {
          return h(Chip, { key: item.id, label: item.label, active: app.lang === item.id, onClick: function () { app.setLang(item.id); } });
        }))),

        h(Card, {
          title: t('k417'),
          tip: t('k418'),
          right: h(Btn, { label: running ? t('k419') : t('k420'), tone: 'primary', disabled: running, onClick: runSelfCheck }),
        },
          !checks
            ? h('div', { style: S.cardNote }, t('k421'))
            : h(Table, {
              columns: [{ label: t('k422'), flex: 2 }, { label: t('k384'), flex: 0.7 }, { label: 'HTTP', flex: 0.5, align: 'right' }, { label: t('k423'), flex: 0.6, align: 'right' }, { label: t('k424'), flex: 3 }],
              rows: checks.map(function (item) {
                return {
                  tone: item.ok ? undefined : 'warn',
                  cells: [
                    h('span', null, item.name),
                    h(Badge, { tone: item.ok ? 'ok' : 'bad', text: item.ok ? t('k425') : t('k200') }),
                    h('span', { style: S.mono }, item.status || '-'),
                    h('span', { style: S.mono }, fmtMs(item.ms)),
                    h('span', { style: { fontSize: 11, color: item.ok ? C.muted : C.bad } }, truncate(item.detail || item.error || '', 120)),
                  ],
                };
              }),
            })),

        h(Card, { title: t('k426'), note: t('k427') },
          h(Table, {
            columns: [{ label: '#', flex: 0.25, align: 'right' }, { label: t('k428'), flex: 2.6 }, { label: t('k429'), flex: 0.7 }, { label: t('k012'), flex: 4 }],
            rows: menu.map(function (item) {
              return {
                cells: [
                  h('span', { style: S.mono }, String(item.no)),
                  h('span', { style: { fontWeight: 600 } }, item.title),
                  h(Badge, { tone: item.mode === 'panel' ? 'ok' : item.mode === 'split' ? 'warn' : 'idle', text: item.mode }),
                  h('span', { style: { fontSize: 11, color: C.muted, whiteSpace: 'normal' } }, item.note),
                ],
              };
            }),
          })),

        h(Card, {
          title: t('k430'),
          tip: t('k431'),
          right: h('div', { style: S.rowTight }, [
            { id: 'panel', label: t('k432') },
            { id: 'menu', label: t('k433') },
            { id: 'disabled', label: t('k434') },
            { id: 'all', label: t('k254') },
          ].map(function (item) {
            return h(Chip, { key: item.id, label: item.label, active: mode === item.id, onClick: function () { setMode(item.id); } });
          })),
        },
          h(Table, {
            columns: [{ label: 'flag', flex: 1.4 }, { label: t('k435'), flex: 0.6 }, { label: t('k429'), flex: 0.6 }, { label: t('k058'), flex: 0.7 }, { label: t('k012'), flex: 4 }],
            rows: filteredFlags.map(function (item) {
              return {
                cells: [
                  h('span', { style: S.mono }, item.flag),
                  h('span', { style: { fontSize: 11, color: C.muted } }, item.kind),
                  h(Badge, { tone: item.mode === 'panel' ? 'ok' : item.mode === 'menu' ? 'warn' : 'idle', text: item.mode }),
                  h('span', { style: { fontSize: 11, color: C.muted } }, item.where),
                  h('span', { style: { fontSize: 11, color: C.muted, whiteSpace: 'normal' } }, item.note),
                ],
              };
            }),
          })),

        h('div', { style: S.grid2 },
          h(Card, { title: t('k436') },
            h(KV, { items: [
              { label: 'launcherRoot', value: launcher.root || t('k437') },
              { label: t('k438'), value: launcher.rootSource },
              { label: t('k439'), value: launcher.entryPath },
              { label: 'python', value: launcher.python ? (launcher.python.path + t('k044') + launcher.python.source + t('k081')) : '-' },
              { label: 'routerBase', value: status.router && status.router.base },
              { label: 'shimStatusUrl', value: status.shim && status.shim.url },
              { label: t('k440'), value: launcher.commandHint },
            ] })),
          h(Card, { title: t('k441') },
            h('div', { style: S.colGap }, (caps.boundaries || []).map(function (item, index) {
              return h('div', { key: 'b' + index, style: S.cardFlat },
                h('div', { style: { fontSize: 12, fontWeight: 600 } }, item.title),
                h('div', { style: S.cardNote }, item.detail));
            })))));
    }


    // ---------------------------------------------------------------- 首启向导（T15）

    function setupJobLabel(kind) {
      if (kind === 'download-llamacpp') return t('k442');
      if (kind === 'build-llamacpp') return t('k443');
      if (kind === 'install-payload') return t('k444');
      return kind ? String(kind) : t('k445');
    }

    function setupJobTone(state) {
      if (state === 'succeeded') return 'ok';
      if (state === 'failed') return 'bad';
      if (state === 'cancelled') return 'warn';
      return 'warn';
    }

    /**
     * 向导视图：把 setup/* 与 jobs/* 串成「新机器从零到可用」的一条线。
     * 只做 fetch + 展示；所有校验、写入、权限门都在服务端（core/adapters）。
     */
    function ViewSetup(props) {
      var app = props.app;
      var setup = app.setup;
      var caps = app.caps();
      var writeOn = Boolean(caps.allowLauncherWrites);
      var launchOn = Boolean(caps.allowLaunch);

      var busyState = React.useState('');
      var busy = busyState[0];
      var setBusy = busyState[1];
      var msgState = React.useState(null);
      var message = msgState[0];
      var setMessage = msgState[1];
      var detectState = React.useState(null);
      var detectResult = detectState[0];
      var setDetectResult = detectState[1];
      var jobState = React.useState(null);
      var job = jobState[0];
      var setJob = jobState[1];
      var jobIdState = React.useState('');
      var activeJobId = jobIdState[0];
      var setActiveJobId = jobIdState[1];
      var jobLogState = React.useState([]);
      var jobLog = jobLogState[0];
      var setJobLog = jobLogState[1];
      var payloadPlanState = React.useState(null);
      var payloadPlan = payloadPlanState[0];
      var setPayloadPlan = payloadPlanState[1];
      var sourceState = React.useState('');
      var source = sourceState[0];
      var setSource = sourceState[1];
      var modelPlanState = React.useState(null);
      var modelPlan = modelPlanState[0];
      var setModelPlan = modelPlanState[1];
      var modelResultState = React.useState(null);
      var modelResult = modelResultState[0];
      var setModelResult = modelResultState[1];
      var variantState = React.useState('auto');
      var variant = variantState[0];
      var setVariant = variantState[1];
      var buildNoState = React.useState('');
      var buildNo = buildNoState[0];
      var setBuildNo = buildNoState[1];
      var sourceDirState = React.useState('');
      var sourceDir = sourceDirState[0];
      var setSourceDir = sourceDirState[1];
      var importFromState = React.useState('');
      var importFrom = importFromState[0];
      var setImportFrom = importFromState[1];
      var routerResultState = React.useState(null);
      var routerResult = routerResultState[0];
      var setRouterResult = routerResultState[1];
      var smokeResultState = React.useState(null);
      var smokeResult = smokeResultState[0];
      var setSmokeResult = smokeResultState[1];
      var profilePathState = React.useState('');
      var profilePath = profilePathState[0];
      var setProfilePath = profilePathState[1];
      var profilePlanState = React.useState(null);
      var profilePlan = profilePlanState[0];
      var setProfilePlan = profilePlanState[1];
      var profileResultState = React.useState(null);
      var profileResult = profileResultState[0];
      var setProfileResult = profileResultState[1];

      // 轮询活动作业：900ms 一次；到终态后拉一次日志并刷新部署状态。
      React.useEffect(function () {
        if (!activeJobId) return undefined;
        var stopped = false;
        var finishedId = activeJobId;
        function tick() {
          apiGetSoft('/api/dsh-llamacpp/jobs/' + encodeURIComponent(finishedId)).then(function (body) {
            if (stopped) return;
            if (!body || body.ok !== true || !body.job) {
              setActiveJobId('');
              setBusy('');
              setMessage({ tone: 'bad', text: t('k446'), hint: body && body.error ? String(body.error) : null });
              return;
            }
            var current = body.job;
            setJob(current);
            if (current.state !== 'succeeded' && current.state !== 'failed' && current.state !== 'cancelled') return;
            setActiveJobId('');
            setBusy('');
            apiGetSoft('/api/dsh-llamacpp/jobs/' + encodeURIComponent(finishedId) + '/log?tail=12').then(function (logBody) {
              if (logBody && logBody.ok) setJobLog(logBody.lines || []);
            });
            if (current.state === 'succeeded') {
              setMessage({ tone: 'ok', text: setupJobLabel(current.kind) + t('k447') });
            } else if (current.state === 'failed') {
              var err = current.error || {};
              setMessage({
                tone: 'bad',
                text: setupJobLabel(current.kind) + t('k448') + (err.message || err.code || t('k010')),
                hint: err.hint || null,
              });
            } else {
              setMessage({ tone: 'warn', text: t('k449'), hint: null });
            }
            if (app.loadSetup) app.loadSetup();
            if (app.refreshStatus) app.refreshStatus();
          });
        }
        tick();
        var timer = setInterval(tick, 900);
        return function () { stopped = true; clearInterval(timer); };
      }, [activeJobId]);

      function failWith(error) {
        var body = (error && error.body) || {};
        setMessage({ tone: 'bad', text: errText(error), hint: body.hint || null });
      }

      function post(path, payload, key) {
        setBusy(key);
        setMessage(null);
        return apiPostSoft(path, payload || {});
      }

      function beginJob(body) {
        if (!body || body.ok !== true || !body.job) {
          setMessage({ tone: 'bad', text: (body && body.error) || t('k450'), hint: body && body.hint });
          return;
        }
        setJobLog([]);
        setJob(body.job);
        setActiveJobId(body.job.id);
        setBusy('job');
      }

      function runDetect() {
        post('/api/dsh-llamacpp/setup/detect', {}, 'detect').then(function (body) {
          setDetectResult(body);
          setBusy('');
          setMessage({ tone: 'ok', text: t('k451') + ((body.recommendation && body.recommendation.variant) || 'cpu') });
        }).catch(function (error) { setBusy(''); failWith(error); });
      }

      function runInstall() {
        var payload = { variant: variant };
        if (buildNo && buildNo.trim()) payload.build = buildNo.trim();
        post('/api/dsh-llamacpp/setup/install-llamacpp', payload, 'install').then(function (body) {
          setBusy('');
          beginJob(body);
        }).catch(function (error) { setBusy(''); failWith(error); });
      }

      function runBuild() {
        var payload = {};
        if (importFrom && importFrom.trim()) {
          payload.importFrom = importFrom.trim();
        } else if (sourceDir && sourceDir.trim()) {
          payload.sourceDir = sourceDir.trim();
          payload.variant = variant === 'cuda' ? 'cuda' : 'cpu';
        } else {
          setMessage({ tone: 'warn', text: t('k452') });
          return;
        }
        post('/api/dsh-llamacpp/setup/build-llamacpp', payload, 'build').then(function (body) {
          setBusy('');
          beginJob(body);
        }).catch(function (error) { setBusy(''); failWith(error); });
      }

      function runPayloadPlan() {
        post('/api/dsh-llamacpp/setup/install-payload', {}, 'payload-plan').then(function (body) {
          setPayloadPlan(body);
          setBusy('');
          setMessage({ tone: 'ok', text: t('k453') });
        }).catch(function (error) { setBusy(''); failWith(error); });
      }

      function runPayloadApply(force) {
        post('/api/dsh-llamacpp/setup/install-payload', { apply: true, force: Boolean(force) }, 'payload-apply').then(function (body) {
          setBusy('');
          setPayloadPlan(null);
          beginJob(body);
        }).catch(function (error) { setBusy(''); failWith(error); });
      }

      function runImportPreview() {
        if (!source.trim()) {
          setMessage({ tone: 'warn', text: t('k454') });
          return;
        }
        post('/api/dsh-llamacpp/setup/import-model', { source: source.trim(), plan: true }, 'import-plan').then(function (body) {
          setModelPlan(body);
          setBusy('');
          setMessage({ tone: 'ok', text: t('k455') + (body.destDir || '') });
        }).catch(function (error) { setBusy(''); failWith(error); });
      }

      function runImport() {
        if (!source.trim()) {
          setMessage({ tone: 'warn', text: t('k454') });
          return;
        }
        post('/api/dsh-llamacpp/setup/import-model', { source: source.trim() }, 'import').then(function (body) {
          setModelResult(body);
          setModelPlan(null);
          setBusy('');
          setMessage({ tone: 'ok', text: t('k456') + (body.destDir || '') });
          if (app.loadSetup) app.loadSetup();
        }).catch(function (error) { setBusy(''); failWith(error); });
      }

      function runApplyUpdate() {
        post('/api/dsh-llamacpp/jobs', { kind: 'apply-update' }, 'apply-update').then(function (body) {
          setBusy('');
          beginJob(body);
        }).catch(function (error) { setBusy(''); failWith(error); });
      }

      function runStartRouter() {
        post('/api/dsh-llamacpp/setup/start-router', {}, 'router').then(function (body) {
          setRouterResult(body);
          setBusy('');
          setMessage({
            tone: 'ok',
            text: body.reused ? t('k457') : (t('k458') + (body.pid || '-')),
          });
          if (app.loadSetup) app.loadSetup();
        }).catch(function (error) { setBusy(''); failWith(error); });
      }

      function runSmoke() {
        post('/api/dsh-llamacpp/setup/smoke', {}, 'smoke').then(function (body) {
          setSmokeResult(body);
          setBusy('');
          setMessage({ tone: 'ok', text: t('k459') + (body.reply || '') });
          if (app.loadSetup) app.loadSetup();
        }).catch(function (error) { setBusy(''); failWith(error); });
      }

      function effectiveProfilePath() {
        return String(profilePath || (setup && setup.profilePath) || '').trim();
      }

      function runProfilePlan() {
        var target = effectiveProfilePath();
        if (!target) {
          setMessage({ tone: 'warn', text: t('k460') });
          return;
        }
        post('/api/dsh-llamacpp/setup/profile-append', { profilePath: target }, 'profile-plan').then(function (body) {
          setProfilePlan(body);
          setBusy('');
          setMessage({ tone: 'ok', text: t('k461') });
        }).catch(function (error) { setBusy(''); failWith(error); });
      }

      function runProfileApply() {
        var target = effectiveProfilePath();
        var payload = { profilePath: target, apply: true };
        if (profilePlan && profilePlan.beforeSha256) payload.expectedSha = profilePlan.beforeSha256;
        post('/api/dsh-llamacpp/setup/profile-append', payload, 'profile-apply').then(function (body) {
          setProfileResult(body);
          setProfilePlan(null);
          setBusy('');
          setMessage({
            tone: 'ok',
            text: body.changed === false
              ? t('k462')
              : (t('k463') + (body.backup || t('k112')) + t('k081')),
          });
        }).catch(function (error) { setBusy(''); failWith(error); });
      }

      function cancelActiveJob() {
        if (!job || !job.id) return;
        apiPostSoft('/api/dsh-llamacpp/jobs/' + encodeURIComponent(job.id) + '/cancel', {}).then(function () {
          setMessage({ tone: 'warn', text: t('k464') + job.id });
        }).catch(function (error) { failWith(error); });
      }

      if (!setup) return h(LoadingBlock, { hint: t('k465') });
      if (setup.ok === false) {
        return h(ErrorCard, {
          title: t('k466'),
          message: setup.error || t('k467'),
          detail: setup.code === 'launcher_root_missing'
            ? t('k468')
            : null,
          hint: setup.hint || null,
          onRetry: app.loadSetup,
          retryLabel: t('k015'),
        });
      }

      var writeHint = writeOn ? '' : t('k469');
      var launchHint = launchOn ? '' : t('k470');
      var steps = setup.steps || [];
      var binary = setup.binary || {};
      var payload = setup.payload || {};
      var models = (setup.models && setup.models.models) || [];
      var routerInfo = setup.router || {};
      var configInfo = setup.config || { iniPath: '', exists: false };

      function progressBar() {
        if (!job) return null;
        var pct = Math.max(0, Math.min(100, Number(job.progress && job.progress.pct) || 0));
        return h('div', { style: { height: 8, borderRadius: 999, background: C.fill, overflow: 'hidden' } },
          h('div', {
            style: {
              height: '100%', width: pct + '%', transition: 'width .25s ease',
              background: job.state === 'failed' ? C.bad : job.state === 'cancelled' ? C.warn : C.brand,
            },
          }));
      }

      function jobCard() {
        if (!job) return null;
        var err = job.error || {};
        var p = job.progress || {};
        return h(Card, {
          title: t('k471') + setupJobLabel(job.kind),
          right: h('div', { style: S.rowTight },
            h(Badge, { tone: setupJobTone(job.state), text: job.state }),
            (job.state === 'queued' || job.state === 'running')
              ? h(Btn, { label: t('k355'), small: true, tone: 'danger', onClick: cancelActiveJob })
              : null),
        },
          progressBar(),
          h('div', { style: Object.assign({}, S.rowSpace, { fontSize: 12, color: C.muted }) },
            h('span', { style: S.mono }, (p.phase || '-') + ' · ' + Math.round(Number(p.pct) || 0) + '%'),
            p.detail ? h('span', { style: S.ellipsis, title: String(p.detail) }, String(p.detail)) : null,
            h('span', { style: S.spacer }),
            h('span', { style: S.mono }, job.id || '')),
          job.state === 'failed'
            ? h(ErrorCard, { title: t('k472'), message: (err.code ? '[' + err.code + '] ' : '') + (err.message || t('k010')), hint: err.hint || null })
            : null,
          job.result ? h('pre', { style: Object.assign({}, S.pre, { maxHeight: 180 }) }, JSON.stringify(job.result, null, 2)) : null,
          jobLog.length ? h('pre', { style: Object.assign({}, S.pre, { maxHeight: 160 }) }, jobLog.join('\n')) : null);
      }

      var stepRows = steps.map(function (step, index) {
        var next = setup.nextStep === step.id || (step.id === 'payload' && setup.nextStep === 'upgrade-payload') || (step.id === 'model' && (setup.nextStep === 'fix-model' || setup.nextStep === 'apply-update')) || (step.id === 'router' && setup.nextStep === 'port-conflict') || (step.id === 'smoke' && setup.nextStep === 'run-inference');
        return h('div', { key: 'step-' + step.id, style: S.cardFlat },
          h('div', { style: S.rowSpace },
            h('span', { style: { fontSize: 10, color: C.faint, fontVariantNumeric: 'tabular-nums' } }, '0' + (index + 1)),
            h('span', { style: { fontSize: 13, fontWeight: 600, flex: '1 1 auto', minWidth: 0 } }, step.title),
            next ? h(Tag, { label: t('k473') }) : null,
            h(Badge, { tone: step.done ? 'ok' : 'idle', text: step.done ? t('k474') : t('k475') })));
      });

      var warnings = setup.warnings || [];

      return h('div', { style: S.sectionGap },
        message
          ? h('div', {
            style: {
              border: '1px solid ' + badgeToneColor(message.tone === 'ok' ? 'ok' : message.tone === 'warn' ? 'warn' : message.tone === 'bad' ? 'bad' : 'idle'),
              borderRadius: 12, padding: '9px 12px', fontSize: 12,
              background: badgeToneTint(message.tone === 'ok' ? 'ok' : message.tone === 'warn' ? 'warn' : 'bad'),
              display: 'flex', flexDirection: 'column', gap: 4,
            },
          },
            h('div', { style: { fontWeight: 600 } }, message.text || ''),
            message.hint ? h('div', { style: S.cardNote }, message.hint) : null)
          : null,

        h(Card, {
          title: t('k476'),
          note: setup.nextStep === 'ready'
            ? t('k477')
            : (t('k478') + String(setup.nextStep || '-') + t('k479')),
          tip: t('k480') + (setup.launcherRoot || '-') + ' / ' + (setup.chatDir || '-'),
          right: h('div', { style: S.rowTight },
            h(Btn, { label: busy === 'detect' ? t('k481') : t('k482'), small: true, icon: 'info', disabled: busy === 'detect', onClick: runDetect }),
            h(Btn, { label: t('k483'), small: true, icon: 'refresh', onClick: function () { if (app.loadSetup) app.loadSetup(); } })),
        },
          h('div', { style: S.colGap }, stepRows),
          warnings.length
            ? h('div', { style: S.colGap }, warnings.map(function (item, index) {
              return h('div', { key: 'warn' + index, style: Object.assign({}, S.cardFlat, { borderColor: C.warn }) },
                h('div', { style: { fontSize: 12, fontWeight: 600, color: C.warn } }, (item.model ? item.model + ' · ' : '') + (item.code || 'warning')),
                h('div', { style: S.cardNote }, item.message || ''),
                item.hint ? h('div', { style: S.cardNote }, item.hint) : null);
            }))
            : null),

        jobCard(),

        detectResult
          ? h(Card, { title: t('k484'), note: t('k485') },
            h('div', { style: S.grid2 },
              h(KV, {
                items: [
                  { label: 'GPU', value: detectResult.gpu ? (detectResult.gpu.name + (detectResult.gpu.driver ? t('k486') + detectResult.gpu.driver + t('k081') : '')) : t('k487') },
                  { label: 'CUDA', value: detectResult.cuda && detectResult.cuda.available ? t('k488') : t('k489') },
                  { label: t('k490'), value: (detectResult.recommendation && detectResult.recommendation.variant) || 'cpu' },
                  { label: 'CPU', value: detectResult.cpu && detectResult.cpu.model ? detectResult.cpu.model : '-' },
                  { label: t('k491'), value: detectResult.memoryGiB ? detectResult.memoryGiB + ' GiB' : '-' },
                  { label: t('k492'), value: detectResult.vcRuntime ? (detectResult.vcRuntime.present ? t('k493') : (t('k494') + ((detectResult.vcRuntime.missing || []).join(', ') || '-'))) : '-' },
                  { label: t('k495'), value: detectResult.disk && detectResult.disk.ok ? (detectResult.disk.path + t('k496') + detectResult.disk.freeGiB + ' GiB') : '-' },
                ],
              }),
              h('div', { style: S.colGap },
                (detectResult.warnings || []).length
                  ? detectResult.warnings.map(function (item, index) {
                    return h('div', { key: 'dw' + index, style: Object.assign({}, S.cardFlat, { borderColor: C.warn }) },
                      h('div', { style: { fontSize: 12, fontWeight: 600, color: C.warn } }, item.code || 'warning'),
                      h('div', { style: S.cardNote }, item.message || ''),
                      item.hint ? h('div', { style: S.cardNote }, item.hint) : null);
                  })
                  : h('div', { style: S.cardNote }, t('k497')))))
          : null,

        h(Card, {
          title: t('k498'),
          note: binary.exists
            ? (t('k499') + (binary.path || '') + (binary.version ? ' · ' + binary.version : ''))
            : t('k500'),
          right: h(Badge, { tone: binary.exists ? 'ok' : 'idle', text: binary.exists ? t('k493') : t('k501') }),
          tip: t('k502'),
        },
          h('div', { style: S.rowSpace },
            h('span', { style: S.cardNote }, t('k503')),
            h(Seg, {
              value: variant,
              options: [
                { value: 'auto', label: t('k504') },
                { value: 'cpu', label: 'CPU' },
                { value: 'cuda', label: 'CUDA' },
              ],
              onChange: function (value) { setVariant(value); },
            }),
            h(TextInput, {
              value: buildNo, onChange: setBuildNo, placeholder: t('k505'), style: { width: 200 },
            }),
            h(Btn, {
              label: busy === 'install' ? t('k506') : t('k507'),
              tone: 'primary', icon: 'play',
              disabled: !writeOn || busy === 'install' || busy === 'job',
              title: writeHint || t('k508'),
              onClick: runInstall,
            })),
          !writeOn ? h('div', { style: S.cardNote }, t('k509') + writeHint) : null),

        h(Card, {
          title: t('k510'),
          note: payload.installed
            ? (t('k511') + (payload.skillVersion || '-') + t('k512') + (payload.payloadVersion || '-') + ' · ' + (payload.files || 0) + t('k513')
              + (payload.contract ? (payload.contract.compatible ? t('k514') : t('k515') + ((payload.contract.missing || []).join(', ') || t('k516'))) : ''))
            : t('k517'),
          right: h(Badge, {
            tone: payload.installed ? (payload.contract && payload.contract.old ? 'warn' : 'ok') : 'idle',
            text: payload.installed ? (payload.contract && payload.contract.old ? t('k518') : t('k493')) : t('k501'),
          }),
          tip: t('k519'),
        },
          payload.contract && payload.contract.old
            ? h('div', { style: Object.assign({}, S.cardFlat, { borderColor: C.warn }) },
              h('div', { style: { fontSize: 12, fontWeight: 600, color: C.warn } }, t('k520')),
              h('div', { style: S.cardNote }, payload.contract.hint || (t('k521') + ((payload.contract.missing || []).join(', ') || '-')))
            )
            : null,
          h('div', { style: S.rowSpace },
            h(Btn, { label: busy === 'payload-plan' ? t('k286') : t('k522'), small: true, icon: 'info', disabled: busy === 'payload-plan', onClick: runPayloadPlan }),
            h(Btn, {
              label: busy === 'payload-apply' ? t('k506') : (payload.installed ? t('k523') : t('k524')),
              tone: 'primary', icon: 'play',
              disabled: !writeOn || busy === 'payload-apply' || busy === 'job',
              title: writeHint || t('k525'),
              onClick: function () { runPayloadApply(false); },
            }),
            payloadPlan && payloadPlan.conflicts && payloadPlan.conflicts.length
              ? h(Btn, {
                label: t('k526') + payloadPlan.conflicts.length + t('k081'),
                tone: 'danger', small: true,
                disabled: !writeOn || busy === 'payload-apply' || busy === 'job',
                title: t('k527'),
                onClick: function () { runPayloadApply(true); },
              })
              : null),
          payloadPlan
            ? h('div', { style: S.colGap },
              h('div', { style: S.cardNote }, t('k528') + ((payloadPlan.entries || []).filter(function (e) { return e.action !== 'same'; }).length)
                + t('k529') + ((payloadPlan.entries || []).filter(function (e) { return e.action === 'same'; }).length)
                + t('k530') + ((payloadPlan.conflicts || []).length)),
              h(Table, {
                columns: [{ label: t('k531'), flex: 2 }, { label: t('k029'), flex: 0.7 }, { label: t('k012'), flex: 2.4 }],
                rows: (payloadPlan.entries || []).map(function (entry) {
                  return {
                    cells: [
                      h('span', { style: S.mono }, entry.name || ''),
                      h(Badge, {
                        tone: entry.action === 'same' ? 'idle' : entry.action === 'conflict' ? 'bad' : 'ok',
                        text: entry.action || '-',
                      }),
                      h('span', { style: S.cardNote }, entry.reason || entry.note || ''),
                    ],
                  };
                }),
              }))
            : null),

        h(Card, {
          title: t('k532'),
          note: models.length
            ? (t('k533') + models.length + t('k534') + models.filter(function (m) { return m.ok; }).length + t('k535'))
            : t('k536'),
          right: h(Badge, { tone: models.some(function (m) { return m.ok; }) ? 'ok' : 'idle', text: models.length ? (models.length + t('k537')) : t('k538') }),
          tip: t('k539'),
        },
          models.length
            ? h('div', { style: S.colGap }, models.map(function (model) {
              return h('div', { key: model.name, style: S.cardFlat },
                h('div', { style: S.rowSpace },
                  h('span', { style: { fontSize: 12, fontWeight: 600 } }, model.name),
                  h(Badge, { tone: model.ok ? 'ok' : 'bad', text: model.ok ? t('k488') : t('k540') }),
                  model.mmproj ? h(Tag, { label: 'mmproj' }) : null,
                  model.draft ? h(Tag, { label: 'draft/MTP' }) : null,
                  model.sharded ? h(Tag, { label: t('k541') }) : null,
                  h('span', { style: S.spacer }),
                  h('span', { style: S.cardNote }, fmtBytes(model.totalBytes || 0))),
                (model.issues || []).length
                  ? h('div', { style: S.cardNote }, (model.issues || []).map(function (i) { return i.message; }).join(t('k542')))
                  : null);
            }))
            : null,
          h('div', { style: S.rowSpace },
            h(TextInput, {
              value: source, onChange: setSource,
              placeholder: t('k543'),
              style: { flex: '1 1 320px' },
            }),
            h(Btn, { label: busy === 'import-plan' ? t('k286') : t('k287'), small: true, icon: 'info', disabled: busy === 'import-plan', onClick: runImportPreview }),
            h(Btn, {
              label: busy === 'import' ? t('k544') : t('k545'),
              tone: 'primary', icon: 'play',
              disabled: !writeOn || busy === 'import' || busy === 'job' || !source.trim(),
              title: writeHint || t('k546'),
              onClick: runImport,
            })),
          modelPlan
            ? h('div', { style: S.cardFlat },
              h('div', { style: S.cardNote }, t('k547') + ((modelPlan.files || []).length) + t('k548') + (modelPlan.destDir || '-')),
              h('pre', { style: Object.assign({}, S.pre, { maxHeight: 160 }) }, (modelPlan.files || []).map(function (f) {
                return f.name + '  ' + fmtBytes(f.size);
              }).join('\n')),
              (modelPlan.warnings || []).map(function (w, i) {
                return h('div', { key: 'mw' + i, style: { fontSize: 11, color: C.warn } }, w.message || '');
              }))
            : null,
          modelResult
            ? h('div', { style: S.cardFlat },
              h('div', { style: { fontSize: 12, fontWeight: 600 } }, t('k549') + (modelResult.modelName || '') + ' → ' + (modelResult.destDir || '')),
              h('div', { style: S.cardNote }, t('k550') + ((modelResult.copied || []).length) + t('k513')))
            : null,
          h('div', { style: Object.assign({}, S.cardFlat, { borderColor: configInfo.exists ? C.line : C.warn }) },
            h('div', { style: S.rowSpace },
              h('span', { style: { fontSize: 12, fontWeight: 600 } }, 'models-config.ini'),
              h(Badge, { tone: configInfo.exists ? 'ok' : 'warn', text: configInfo.exists ? t('k551') : t('k552') }),
              h('span', { style: Object.assign({}, S.cardNote, { flex: '1 1 auto', minWidth: 0, wordBreak: 'break-word' }) }, configInfo.iniPath || '-'),
              h(Btn, {
                label: busy === 'apply-update' ? t('k506') : t('k553'),
                small: true, icon: 'play',
                disabled: !writeOn || busy === 'apply-update' || busy === 'job',
                title: writeHint || t('k554'),
                onClick: runApplyUpdate,
              })),
            h('div', { style: S.cardNote }, configInfo.exists
              ? t('k555')
              : t('k556')))),

        h(Card, {
          title: t('k557'),
          note: routerInfo.healthy
            ? (t('k558') + (routerInfo.base || '') + t('k559'))
            : (routerInfo.listening
              ? (t('k033') + (routerInfo.port || '-') + t('k560'))
              : t('k561')),
          right: h(Badge, { tone: routerInfo.healthy ? 'ok' : routerInfo.listening ? 'warn' : 'idle', text: routerInfo.healthy ? t('k049') : routerInfo.listening ? t('k562') : t('k050') }),
          tip: t('k563'),
        },
          h('div', { style: S.rowSpace },
            h(Btn, {
              label: busy === 'router' ? t('k066') : t('k564'),
              tone: 'primary', icon: 'play',
              disabled: !launchOn || busy === 'router' || busy === 'job',
              title: launchHint || t('k565'),
              onClick: runStartRouter,
            }),
            !launchOn ? h('span', { style: S.cardNote }, t('k566') + launchHint) : null),
          routerResult
            ? h('div', { style: S.cardFlat },
              h(KV, {
                items: [
                  { label: t('k384'), value: routerResult.reused ? t('k567') : ('PID ' + (routerResult.pid || '-')) },
                  { label: t('k391'), value: routerResult.baseUrl || routerResult.base || '-' },
                  { label: t('k222'), value: routerResult.port },
                  { label: t('k568'), value: routerResult.startedAt || '-' },
                ],
              }))
            : null),

        h(Card, {
          title: t('k569'),
          note: setup.smoke && setup.smoke.ok
            ? (t('k570') + (setup.smoke.model || '-') + ' @ ' + (setup.smoke.at || '-'))
            : t('k571'),
          right: h(Badge, { tone: setup.smoke && setup.smoke.ok ? 'ok' : 'idle', text: setup.smoke && setup.smoke.ok ? t('k572') : t('k573') }),
          tip: t('k574'),
        },
          h('div', { style: S.rowSpace },
            h(Btn, {
              label: busy === 'smoke' ? t('k575') : t('k576'),
              tone: 'primary', icon: 'play',
              disabled: !launchOn || busy === 'smoke' || busy === 'job',
              title: launchHint || t('k577'),
              onClick: runSmoke,
            })),
          smokeResult
            ? h('div', { style: S.cardFlat },
              h(KV, {
                items: [
                  { label: t('k004'), value: smokeResult.model || '-' },
                  { label: t('k578'), value: smokeResult.reply || '-' },
                  { label: t('k423'), value: fmtMs(smokeResult.elapsedMs) },
                  { label: 'usage', value: smokeResult.usage ? JSON.stringify(smokeResult.usage) : '-' },
                  { label: 'timings', value: smokeResult.timings ? JSON.stringify(smokeResult.timings) : '-' },
                ],
              }))
            : null),

        h(Card, {
          title: t('k579'),
          note: t('k580'),
          tip: t('k581'),
        },
          h('div', { style: S.rowSpace },
            h(TextInput, {
              value: profilePath || (setup.profilePath || ''),
              onChange: setProfilePath,
              placeholder: 'C:\\Users\\you\\.dsh\\profiles\\default\\cordis.patch.yml',
              style: { flex: '1 1 320px' },
            }),
            h(Btn, { label: busy === 'profile-plan' ? t('k286') : t('k582'), small: true, icon: 'info', disabled: busy === 'profile-plan', onClick: runProfilePlan }),
            h(Btn, {
              label: busy === 'profile-apply' ? t('k583') : t('k584'),
              tone: 'primary', icon: 'play',
              disabled: !writeOn || !profilePlan || busy === 'profile-apply',
              title: writeHint || t('k585'),
              onClick: runProfileApply,
            })),
          profilePlan
            ? h('div', { style: S.colGap },
              h('div', { style: S.cardNote }, t('k586') + ((profilePlan.rows || []).map(function (r) { return r.id; }).join(' / '))),
              h('pre', { style: Object.assign({}, S.pre, { maxHeight: 200 }) }, (profilePlan.diff || []).map(function (line) {
                return (line.prefix || line.op || ' ') + ' ' + (line.text !== undefined ? line.text : line);
              }).join('\n')))
            : null,
          profileResult
            ? h('div', { style: S.cardFlat },
              h(KV, {
                items: [
                  { label: t('k384'), value: profileResult.changed === false ? t('k587') : t('k588') },
                  { label: 'profile', value: profileResult.profilePath || '-' },
                  { label: t('k589'), value: profileResult.backup || t('k590') },
                ],
              }))
            : null),

        h(Card, {
          title: t('k591'),
          note: t('k592'),
        },
          h('div', { style: S.grid2 },
            h('div', { style: S.colGap },
              h('div', { style: { fontSize: 12, fontWeight: 600 } }, t('k593')),
              h(TextInput, { value: sourceDir, onChange: setSourceDir, placeholder: t('k594') }),
              h('div', { style: S.rowTight },
                h(Seg, {
                  value: variant === 'cuda' ? 'cuda' : 'cpu',
                  options: [{ value: 'cpu', label: 'CPU' }, { value: 'cuda', label: 'CUDA' }],
                  onChange: function (value) { setVariant(value); },
                }),
                h(Btn, {
                  label: busy === 'build' ? t('k506') : t('k595'),
                  small: true, icon: 'play',
                  disabled: !writeOn || busy === 'build' || busy === 'job' || !sourceDir.trim(),
                  title: writeHint || t('k596'),
                  onClick: runBuild,
                }))),
            h('div', { style: S.colGap },
              h('div', { style: { fontSize: 12, fontWeight: 600 } }, t('k597')),
              h(TextInput, { value: importFrom, onChange: setImportFrom, placeholder: 'D:\\downloads\\llama-b13263-bin-win-cpu-x64' }),
              h('div', { style: S.rowTight },
                h(Btn, {
                  label: busy === 'build' ? t('k506') : t('k598'),
                  small: true, icon: 'play',
                  disabled: !writeOn || busy === 'build' || busy === 'job' || !importFrom.trim(),
                  title: writeHint || t('k599'),
                  onClick: runBuild,
                }))))));
    }

    // ===== PANEL =====

    /** 确认态（3 秒自动复位）与 toast 的定时器放在 factory 作用域，避免组件重渲染丢引用。 */
    var PANEL_TIMERS = { confirm: null, toast: null };

    function Panel() {
      var i18nState = React.useState({ ready: false, pref: readLangPref(), error: null });
      var i18n = i18nState[0];
      var setI18n = i18nState[1];
      React.useEffect(function () {
        var alive = true;
        loadI18n(i18n.pref).then(function () {
          if (alive) setI18n({ ready: true, pref: I18N.pref, error: null });
        }, function (error) {
          if (alive) setI18n({ ready: false, pref: i18n.pref, error: String(error && error.message ? error.message : error) });
        });
        return function () { alive = false; };
      }, []);

      // 容器宽度（不是窗口宽度）：面板嵌在 DSH 里只占一部分，用 innerWidth 会偏大。
      var widthPair = useContainerWidth();
      var width = widthPair[0];
      var rootRef = widthPair[1];
      var compact = width <= 1240;
      var narrow = width <= 1060;
      var tiny = width <= 760;

      var statusState = React.useState(null);
      var status = statusState[0];
      var setStatus = statusState[1];
      var statusErrState = React.useState(null);
      var statusError = statusErrState[0];
      var setStatusError = statusErrState[1];
      var loadingState = React.useState(true);
      var loading = loadingState[0];
      var setLoading = loadingState[1];

      var viewState = React.useState('overview');
      var view = viewState[0];
      var setView = viewState[1];
      var drawerState = React.useState(null);
      var drawer = drawerState[0];
      var setDrawer = drawerState[1];
      var sidebarState = React.useState(false);
      var sidebarOpen = sidebarState[0];
      var setSidebarOpen = sidebarState[1];
      var toastState = React.useState(null);
      var toast = toastState[0];
      var setToast = toastState[1];

      var runState = React.useState(null);
      var run = runState[0];
      var setRun = runState[1];
      var confirmState = React.useState(null);
      var confirm = confirmState[0];
      var setConfirm = confirmState[1];

      var paramsState = React.useState(null);
      var paramsData = paramsState[0];
      var setParamsData = paramsState[1];
      var paramsErrState = React.useState(null);
      var paramsError = paramsErrState[0];
      var setParamsError = paramsErrState[1];

      var inventoryState = React.useState(null);
      var inventory = inventoryState[0];
      var setInventory = inventoryState[1];
      var inventoryErrState = React.useState(null);
      var inventoryError = inventoryErrState[0];
      var setInventoryError = inventoryErrState[1];

      var logsState = React.useState(null);
      var logs = logsState[0];
      var setLogs = logsState[1];
      var selectedModelState = React.useState('');
      var selectedModel = selectedModelState[0];
      var setSelectedModel = selectedModelState[1];

      // ---- P7：菜单项启动 / router 模型管理 / 端口归属 / 停止 ----
      var launchMenuState = React.useState(null);
      var launchMenu = launchMenuState[0];
      var setLaunchMenu = launchMenuState[1];
      var launchMenuErrState = React.useState(null);
      var launchMenuError = launchMenuErrState[0];
      var setLaunchMenuError = launchMenuErrState[1];
      var routerState = React.useState(null);
      var routerData = routerState[0];
      var setRouterData = routerState[1];
      var routerErrState = React.useState(null);
      var routerError = routerErrState[0];
      var setRouterError = routerErrState[1];
      var routerBusyState = React.useState(null);
      var routerBusy = routerBusyState[0];
      var setRouterBusy = routerBusyState[1];
      var ownersState = React.useState(null);
      var owners = ownersState[0];
      var setOwners = ownersState[1];
      var ownersErrState = React.useState(null);
      var ownersError = ownersErrState[0];
      var setOwnersError = ownersErrState[1];
      var ownersLoadingState = React.useState(false);
      var ownersLoading = ownersLoadingState[0];
      var setOwnersLoading = ownersLoadingState[1];
      var launchBusyState = React.useState(null);
      var launchBusy = launchBusyState[0];
      var setLaunchBusy = launchBusyState[1];
      var stopBusyState = React.useState(null);
      var stopBusy = stopBusyState[0];
      var setStopBusy = stopBusyState[1];
      var setupState = React.useState(null);
      var setup = setupState[0];
      var setSetup = setupState[1];
      var setupJumpedRef = React.useRef(false);

      var now = useTicker(Boolean(run && run.running));

      var refreshStatus = React.useCallback(function () {
        setLoading(true);
        return apiGet('/api/dsh-llamacpp/status')
          .then(function (body) { setStatus(body.status); setStatusError(null); return body.status; })
          .catch(function (error) { setStatusError(errText(error)); return null; })
          .then(function (value) { setLoading(false); return value; });
      }, []);

      var loadParams = React.useCallback(function (force) {
        return apiPost('/api/dsh-llamacpp/run', { action: 'params-json' })
          .then(function (env) {
            var body = env.body || {};
            if (body.ok !== true) {
              var failure = new Error(String(body.error || ('HTTP ' + env.status)));
              failure.status = env.status;
              throw failure;
            }
            var result = body.result || {};
            if (!result.data) {
              throw new Error(result.truncated
                ? t('k600')
                : t('k601'));
            }
            setParamsData(result.data);
            setParamsError(null);
            return result.data;
          })
          .catch(function (error) { setParamsError(errText(error)); return null; });
      }, []);

      var loadInventory = React.useCallback(function () {
        return apiGet('/api/dsh-llamacpp/inventory')
          .then(function (body) { setInventory(body); setInventoryError(null); return body; })
          .catch(function (error) { setInventoryError(errText(error)); return null; });
      }, []);

      var loadLogs = React.useCallback(function () {
        return apiGet('/api/dsh-llamacpp/logs')
          .then(function (body) { setLogs(body.logs); return body.logs; })
          .catch(function () { return null; });
      }, []);

      var loadSetup = React.useCallback(function () {
        return apiGetSoft('/api/dsh-llamacpp/setup/state').then(function (body) {
          setSetup(body);
          // 全新部署（没有 llama-server.exe 或没有载荷）第一次打开面板时直接落在向导页。
          if (!setupJumpedRef.current && body && body.ok === true) {
            setupJumpedRef.current = true;
            if (!body.binary || !body.binary.exists || !body.payload || !body.payload.installed) {
              setView('setup');
            }
          }
          return body;
        });
      }, []);

      React.useEffect(function () {
        var timer = setInterval(function () { refreshStatus(); }, 5000);
        return function () { clearInterval(timer); };
      }, [refreshStatus]);

      React.useEffect(function () {
        loadSetup();
      }, [loadSetup]);

      function refreshAll() {
        refreshStatus();
        loadParams(true);
        loadInventory();
        loadLogs();
        loadLaunchMenu();
        loadRouterModels();
        loadOwners();
        loadSetup();
      }

      function showToast(text, tone) {
        setToast({ text: text, tone: tone || 'ok', at: Date.now() });
        if (PANEL_TIMERS.toast) clearTimeout(PANEL_TIMERS.toast);
        PANEL_TIMERS.toast = setTimeout(function () { setToast(null); }, 3200);
      }

      function armConfirm(action) {
        if (PANEL_TIMERS.confirm) clearTimeout(PANEL_TIMERS.confirm);
        setConfirm({ action: action, at: Date.now() });
        PANEL_TIMERS.confirm = setTimeout(function () { setConfirm(null); }, 3000);
      }

      function clearConfirm() {
        if (PANEL_TIMERS.confirm) clearTimeout(PANEL_TIMERS.confirm);
        setConfirm(null);
      }

      function runAction(action, label, extra) {
        var name = label || action;
        var requestBody = { action: action };
        if (extra && typeof extra === 'object') {
          Object.keys(extra).forEach(function (key) { requestBody[key] = extra[key]; });
        }
        setRun({ action: action, label: name, running: true, startedAt: Date.now(), result: null, error: null });
        apiPost('/api/dsh-llamacpp/run', requestBody)
          .then(function (env) {
            var body = env.body || {};
            if (body.ok !== true) {
              var failure = new Error(String(body.error || (t('k602') + env.status + t('k081'))));
              failure.status = env.status;
              failure.body = body;
              throw failure;
            }
            var result = body.result || {};
            setRun({ action: action, label: name, running: false, startedAt: null, result: result, error: null, status: env.status });
            if (result.type === 'launch' || result.type === 'open') refreshStatus();
            if (result.json && result.data) { setParamsData(result.data); setParamsError(null); }
            if (action === 'apply') { refreshStatus(); loadInventory(); loadLogs(); }
            // launch / load 会带回 params_stale：ini 落后时照常执行，但把"用的是旧值"说出来。
            var staleWarning = (result.warnings || []).filter(function (item) {
              return item && item.code === 'params_stale';
            })[0];
            if (staleWarning) {
              showToast(name + t('k294') + staleWarning.message, 'warn');
            } else {
              showToast(name + t('k294') + (result.verdict || (result.ok ? t('k603') : t('k604'))), result.ok === false ? 'warn' : 'ok');
            }
          })
          .catch(function (error) {
            var body = error.body || {};
            setRun({
              action: action, label: name, running: false, startedAt: null,
              result: null, error: errText(error), hint: body.hint || null, status: error.status,
            });
            showToast(name + t('k448') + errText(error), 'bad');
          });
      }

      // ---- P7 loaders：菜单结构 / router 模型 / 端口归属 ----

      var loadLaunchMenu = React.useCallback(function () {
        return apiGetSoft('/api/dsh-llamacpp/launch-menu').then(function (body) {
          if (body && body.ok) {
            setLaunchMenu(body);
            setLaunchMenuError(null);
          } else {
            setLaunchMenu(null);
            setLaunchMenuError(firstLine(body && body.error) || t('k605'));
          }
          return body;
        });
      }, []);

      var loadRouterModels = React.useCallback(function () {
        return apiGetSoft('/api/dsh-llamacpp/router-models').then(function (body) {
          setRouterData(body);
          setRouterError(body && body.ok ? null : (firstLine(body && body.error) || t('k187')));
          return body;
        });
      }, []);

      var loadOwners = React.useCallback(function () {
        setOwnersLoading(true);
        return apiGetSoft('/api/dsh-llamacpp/port-owners').then(function (body) {
          setOwners(body);
          setOwnersError(body && body.ok ? null : (firstLine(body && body.error) || t('k606')));
          setOwnersLoading(false);
          return body;
        });
      }, []);

      /** 选择一个菜单项直接启动（把选择喂给脚本自己的菜单）。 */
      function launchChoiceAction(target, entry) {
        if (!target || !entry) return;
        var key = target + ':' + entry.n;
        setLaunchBusy(key);
        apiPostSoft('/api/dsh-llamacpp/launch-choice', { target: target, choice: entry.n })
          .then(function (body) {
            showToast(t('k032') + target + ' · ' + entry.label, 'ok');
            setRun({
              action: 'launch-choice', label: t('k075') + target + ' #' + entry.n, running: false, startedAt: null,
              result: { type: 'launch', target: target, port: body.port, bat: body.bat, note: body.note }, error: null,
            });
            refreshStatus();
            setTimeout(loadOwners, 1500);
          })
          .catch(function (error) {
            setRun({
              action: 'launch-choice', label: t('k075') + target + ' #' + entry.n, running: false, startedAt: null,
              result: null, error: errText(error), hint: (error.body && error.body.hint) || null,
            });
            showToast(t('k607') + errText(error), 'bad');
          })
          .then(function () { setLaunchBusy(null); });
      }

      function pollRouter(times) {
        loadRouterModels().then(function (data) {
          var stillLoading = data && data.models && data.models.some(function (item) { return item.loading; });
          if (times > 0 && stillLoading) setTimeout(function () { pollRouter(times - 1); }, 1500);
          else refreshStatus();
        });
      }

      function routerLoadAction(model) {
        // 刷新闸门（2026-12-06）：ini 落后于 overrides 时，加载必然用的是旧配置。
        // 与"停止服务"同一套 3 秒二次确认手势：第一次只上膛，第二次才真发请求。
        // 不改默认语义（没有 stale 时仍是单击即加载）。
        var fresh = app.status && app.status.params;
        var stale = !!(fresh && fresh.stale === true);
        var token = 'router-load:' + model;
        if (stale && !isArmed(token)) {
          armConfirm(token);
          showToast(t('k608'), 'warn');
          return;
        }
        if (stale) clearConfirm();
        setRouterBusy(model);
        apiPostSoft('/api/dsh-llamacpp/router/load', { model: model })
          .then(function (body) {
            if (body && body.alreadyRunning) {
              // 不是失败：模型已经驻留（loaded 或 sleeping）。上游 is_running() 含 SLEEPING，
              // 所以 /models/load 对睡眠中的模型必然 400 "model is already running"。
              // 以前这里会弹红色「加载失败：HTTP 400」——正是 2026-12-01 那次报障。
              showToast(t('k609') + (body.state || 'loaded-or-sleeping') + t('k610'), 'ok');
            } else {
              showToast(t('k611') + model + t('k612'), 'ok');
            }
            pollRouter(20);
          })
          .catch(function (error) {
            var body = error.body || {};
            showToast(t('k613') + errText(error) + (body.hint ? t('k294') + body.hint : ''), 'bad');
          })
          .then(function () { setRouterBusy(null); });
      }

      /** 唤醒 sleeping 模型：宿主发一条 max_tokens:1 的请求，约 24 s。 */
      function routerWakeAction(model) {
        setRouterBusy(model);
        showToast(t('k614') + truncate(model, 26) + t('k615'), 'ok');
        apiPostSoft('/api/dsh-llamacpp/router/wake', { model: model })
          .then(function (body) {
            var ms = body && typeof body.elapsedMs === 'number' ? Math.round(body.elapsedMs / 100) / 10 : null;
            showToast(t('k616') + truncate(model, 24) + (ms === null ? '' : t('k044') + ms + t('k617')), 'ok');
            pollRouter(12);
          })
          .catch(function (error) {
            var body = error.body || {};
            showToast(t('k618') + errText(error) + (body.hint ? t('k294') + body.hint : ''), 'bad');
          })
          .then(function () { setRouterBusy(null); });
      }

      function routerUnloadAction(model) {
        setRouterBusy(model);
        apiPostSoft('/api/dsh-llamacpp/router/unload', { model: model })
          .then(function (body) {
            showToast(body && body.alreadyUnloaded
              ? (t('k619') + truncate(model, 26))
              : (t('k620') + model + t('k621')), 'ok');
            pollRouter(8);
          })
          .catch(function (error) {
            var body = error.body || {};
            showToast(t('k622') + errText(error) + (body.hint ? t('k294') + body.hint : ''), 'bad');
          })
          .then(function () { setRouterBusy(null); });
      }

      /** 有校验的停止：宿主会先查端口归属再决定是否 taskkill。 */
      function stopServiceAction(target) {
        setStopBusy(target);
        apiPostSoft('/api/dsh-llamacpp/service/stop', { target: target })
          .then(function (body) {
            showToast(t('k623') + target + t('k624') + body.pid + t('k081'), 'ok');
            refreshStatus();
            setTimeout(loadOwners, 1200);
          })
          .catch(function (error) { showToast(t('k625') + errText(error), 'bad'); })
          .then(function () { setStopBusy(null); });
      }

      // 首次加载放在所有 loader/action 定义之后：迷你 React（vm 测试壳）会立即执行 effect，
      // 真 React 也要求 effect 回调引用的闭包变量在渲染完成前都已赋值。
      React.useEffect(function () {
        refreshStatus();
        loadParams();
        loadInventory();
        loadLogs();
        loadLaunchMenu();
        loadRouterModels();
        loadOwners();
      }, []);

      // Data loaded before the first-run wizard finishes is stale by the time
      // the user opens another view, so refresh what each view reads on arrival.
      React.useEffect(function () {
        if (view === 'overview' || view === 'services') {
          refreshStatus();
          loadRouterModels();
          if (view === 'services') {
            loadOwners();
            loadLaunchMenu();
          }
        } else if (view === 'models' || view === 'params') {
          loadParams(true);
        } else if (view === 'docs') {
          loadInventory();
        } else if (view === 'logs') {
          loadLogs();
        } else if (view === 'setup') {
          loadSetup();
        }
      }, [view]);

      function caps() { return (status && status.capabilities) || {}; }

      function isArmed(action) { return Boolean(confirm && confirm.action === action); }

      function openDrawer(value) { setDrawer(value); }
      function closeDrawer() { setDrawer(null); }

      /** 逐条打一遍路由（设置页自检）：✓/✗ + HTTP + 耗时 + 错误首行。 */
      function checkRoutes() {
        var results = [];
        var chain = Promise.resolve();
        function timed(name, fn) {
          var started = Date.now();
          return Promise.resolve()
            .then(fn)
            .then(function (detail) {
              results.push({ name: name, status: 200, ms: Date.now() - started, ok: true, detail: detail || '' });
            })
            .catch(function (error) {
              results.push({ name: name, status: error.status || 0, ms: Date.now() - started, ok: false, error: errText(error) });
            });
        }
        function step(name, fn) { chain = chain.then(function () { return timed(name, fn); }); }
        step('GET /status', function () {
          return apiGet('/api/dsh-llamacpp/status').then(function (body) {
            var ports = (body.status && body.status.ports) || [];
            return 'ports=' + ports.length + t('k626') + ((body.status && body.status.router && body.status.router.health) || '-');
          });
        });
        step('GET /inventory', function () {
          return apiGet('/api/dsh-llamacpp/inventory').then(function (body) {
            return 'models=' + ((body.counts && body.counts.models) || 0) + t('k627') + ((body.docs || []).length);
          });
        });
        step('GET /ini', function () {
          return apiGet('/api/dsh-llamacpp/ini').then(function (body) { return 'bytes=' + (body.bytes || 0); });
        });
        step('GET /docs?name=MODELS.md', function () {
          return apiGet('/api/dsh-llamacpp/docs?name=MODELS.md').then(function (body) { return 'bytes=' + (body.bytes || 0); });
        });
        step('GET /logs', function () {
          return apiGet('/api/dsh-llamacpp/logs').then(function (body) { return 'files=' + ((body.logs && body.logs.files) || []).length; });
        });
        step('POST /run {paths}', function () {
          return apiPost('/api/dsh-llamacpp/run', { action: 'paths' }).then(function (env) {
            var body = env.body || {};
            if (body.ok !== true) throw new Error(String(body.error || ('HTTP ' + env.status)));
            return body.result && body.result.exitCode === 0 ? 'exit 0' : ('exit ' + (body.result && body.result.exitCode));
          });
        });
        step('POST /run {params-json}', function () {
          var ready = paramsData ? Promise.resolve(paramsData) : loadParams(true);
          return ready.then(function (data) {
            if (!data || !data.models) throw new Error(t('k628'));
            return 'models=' + data.models.length;
          });
        });
        step(t('k629'), function () {
          var ready = paramsData ? Promise.resolve(paramsData) : loadParams(true);
          return ready.then(function (data) {
            var model = data && data.models && data.models[0];
            if (!model) throw new Error(t('k630'));
            var tunable = null;
            for (var i = 0; i < model.tunables.length; i += 1) if (model.tunables[i].key === 'ctx-size') tunable = model.tunables[i];
            var value = tunable && tunable.effective !== null && tunable.effective !== undefined ? String(tunable.effective) : '65536';
            return apiPostSoft('/api/dsh-llamacpp/param/plan', { rel: model.rel, key: 'ctx-size', value: value })
              .then(function (body) { return t('k631') + String(body.token || '').slice(0, 8) + t('k632'); });
          });
        });
        step(t('k633'), function () {
          return apiPostSoft('/api/dsh-llamacpp/param/apply', { rel: 'x', key: 'ctx-size', value: '1' })
            .then(function () { throw new Error(t('k634')); })
            .catch(function (error) {
              var code = (error.body && error.body.code) || '';
              if (error.status === 403 || code === 'token_required') return t('k635') + (code || '403') + t('k081');
              throw error;
            });
        });
        step(t('k636'), function () {
          return apiGetSoft('/api/dsh-llamacpp/launch-menu').then(function (body) {
            if (!body || typeof body.ok !== 'boolean') throw new Error(t('k637'));
            return body.ok ? ('targets=' + ((body.targets || []).length) + t('k638') + (body.targets || []).reduce(function (sum, item) { return sum + ((item.entries || []).length); }, 0)) : (t('k639') + (body.code || 'unknown'));
          });
        });
        step(t('k640'), function () {
          return apiGetSoft('/api/dsh-llamacpp/router-models').then(function (body) {
            if (!body || typeof body.ok !== 'boolean') throw new Error(t('k637'));
            if (!body.ok) return t('k639') + (body.code || 'unknown');
            return 'models=' + ((body.models || []).length)
              + t('k641') + (body.activeId || t('k112'))
              + t('k044') + (body.activeState || 'none') + t('k081')
              + t('k642') + (body.loadedId || t('k112'))
              + t('k643') + (body.sleepingId || t('k112'));
          });
        });
        step(t('k644'), function () {
          return apiGetSoft('/api/dsh-llamacpp/router-knob').then(function (body) {
            if (!body || typeof body.ok !== 'boolean') throw new Error(t('k637'));
            if (!body.ok) return t('k639') + (body.code || 'unknown') + t('k044') + (body.error || '') + t('k081');
            var knobs = body.knobs || [];
            return 'knobs=' + knobs.length + t('k294')
              + knobs.map(function (item) { return item.key + '=' + (item.value === null ? t('k114') : item.value); }).join(' ')
              + t('k645') + (body.canWrite ? t('k646') : t('k127'));
          });
        });
        step(t('k647'), function () {
          return apiGetSoft('/api/dsh-llamacpp/port-owners').then(function (body) {
            if (!body || typeof body.ok !== 'boolean') throw new Error(t('k637'));
            var owners = body.owners || [];
            return t('k648') + owners.length + t('k649') + owners.filter(function (item) { return item.verified; }).length;
          });
        });
        step(t('k650'), function () {
          return apiGetSoft('/api/dsh-llamacpp/setup/state').then(function (body) {
            if (!body || typeof body.ok !== 'boolean') throw new Error(t('k637'));
            if (!body.ok) return t('k639') + (body.code || 'unknown');
            return 'nextStep=' + (body.nextStep || '-')
              + t('k651') + ((body.steps || []).filter(function (s) { return s.done; }).length) + '/' + ((body.steps || []).length);
          });
        });
        step(t('k652'), function () {
          return apiGetSoft('/api/dsh-llamacpp/jobs').then(function (body) {
            if (!body || typeof body.ok !== 'boolean') throw new Error(t('k637'));
            return 'jobs=' + ((body.jobs || []).length);
          });
        });
        return chain.then(function () { return results; });
      }

      function switchLang(pref) {
        writeLangPref(pref);
        return loadI18n(pref).then(function () {
          setI18n({ ready: true, pref: I18N.pref, error: null });
          // Server-supplied text (warnings, reasons, verdicts, capability tables)
          // is localized per request, so re-fetch everything in the new language.
          setRun(null);
          refreshAll();
        }, function (error) {
          showToast('Language pack failed: ' + String(error && error.message ? error.message : error), 'bad');
        });
      }

      if (!i18n.ready) {
        var waitText = i18n.error ? ('Failed to load language pack: ' + i18n.error) : '...';
        return h('div', { style: S.root }, h('div', { style: S.empty }, waitText));
      }

      var app = {
        status: status,
        statusError: statusError,
        loading: loading,
        view: view,
        setView: setView,
        width: width,
        compact: compact,
        narrow: narrow,
        tiny: tiny,
        run: run,
        running: Boolean(run && run.running),
        caps: caps,
        lang: i18n.pref,
        setLang: switchLang,
        toast: showToast,
        isArmed: isArmed,
        armConfirm: armConfirm,
        clearConfirm: clearConfirm,
        runAction: runAction,
        refreshStatus: refreshStatus,
        refreshAll: refreshAll,
        loadParams: loadParams,
        paramsData: paramsData,
        paramsError: paramsError,
        loadInventory: loadInventory,
        inventory: inventory,
        inventoryError: inventoryError,
        loadLogs: loadLogs,
        logs: logs,
        setup: setup,
        loadSetup: loadSetup,
        openDrawer: openDrawer,
        closeDrawer: closeDrawer,
        selectedModel: selectedModel,
        setSelectedModel: setSelectedModel,
        checkRoutes: checkRoutes,
        clearRun: function () { setRun(null); },
        // ---- P7：菜单启动 / router 模型管理 / 端口归属 / 停止 ----
        launchMenu: launchMenu,
        launchMenuError: launchMenuError,
        loadLaunchMenu: loadLaunchMenu,
        launchBusy: launchBusy,
        launchChoiceAction: launchChoiceAction,
        routerData: routerData,
        routerError: routerError,
        routerBusy: routerBusy,
        loadRouterModels: loadRouterModels,
        routerLoadAction: routerLoadAction,
        routerWakeAction: routerWakeAction,
        routerUnloadAction: routerUnloadAction,
        owners: owners,
        ownersError: ownersError,
        ownersLoading: ownersLoading,
        loadOwners: loadOwners,
        stopBusy: stopBusy,
        stopServiceAction: stopServiceAction,
      };

      var VIEW_TITLES = {
        overview: [t('k001'), t('k653')],
        setup: [t('k002'), t('k654')],
        services: [t('k003'), t('k655')],
        models: [t('k004'), t('k656')],
        params: [t('k005'), t('k657')],
        ops: [t('k006'), t('k658')],
        docs: [t('k007'), t('k659')],
        logs: [t('k008'), t('k660')],
        settings: [t('k009'), t('k661')],
      };

      function renderView() {
        if (view === 'setup') return h(ViewSetup, { app: app });
        if (view === 'services') return h(ViewServices, { app: app });
        if (view === 'models') return h(ViewModels, { app: app });
        if (view === 'params') return h(ViewParams, { app: app });
        if (view === 'ops') return h(ViewOps, { app: app, now: now });
        if (view === 'docs') return h(ViewDocs, { app: app });
        if (view === 'logs') return h(ViewLogs, { app: app });
        if (view === 'settings') return h(ViewSettings, { app: app });
        return h(ViewOverview, { app: app });
      }

      function countsFor(id) {
        var capsValue = caps();
        if (id === 'setup') {
          if (!setup || !setup.steps) return '';
          return setup.steps.filter(function (step) { return step.done; }).length + '/' + setup.steps.length;
        }
        if (id === 'services') {
          var ports = (status && status.ports) || [];
          // 侧栏计数与「服务」视图同口径：分母只算可用目标。
          var usable = ports.filter(function (item) { return item.available !== false; });
          return usable.filter(function (item) { return item.listening; }).length + '/' + usable.length;
        }
        if (id === 'models') return paramsData && paramsData.models ? String(paramsData.models.length) : '';
        if (id === 'logs') return logs && logs.files ? String(logs.files.length) : '';
        if (id === 'ops') return String(Object.keys(readActionMap(capsValue)).length);
        return '';
      }

      /**
       * 状态徽标。`short` = 只给状态词（侧栏底部只有 ~190px，拼上模型名必溢出）；
       * 模型名在侧栏另起一行显示，工具栏仍保留「router 在线 · <id>」。
       */
      function statusBadge(opts) {
        var short = Boolean(opts && opts.short);
        if (statusError) return h(Badge, { tone: 'bad', text: t('k662') });
        if (!status) return h(Badge, { tone: 'idle', text: loading ? t('k022') : t('k663') });
        var shim = status.shim || {};
        // active = loaded 优先，其次 sleeping（sleeping 也算有模型可用）。
        var activeId = (shim.active && shim.active.id) || (routerData && routerData.activeId) || '';
        var activeState = shim.activeState || (routerData && routerData.activeState) || '';
        if (activeId && activeState === 'sleeping') {
          return h(Badge, {
            tone: 'warn',
            title: activeId,
            text: short ? t('k198') : (t('k141') + truncate(activeId, 28) + t('k142')),
          });
        }
        if (activeId) {
          return h(Badge, {
            tone: 'ok',
            title: activeId,
            text: short ? t('k197') : (t('k141') + truncate(activeId, 34)),
          });
        }
        if (status.router && status.router.health === 'ok') {
          return h(Badge, { tone: 'warn', text: short ? t('k664') : t('k665') });
        }
        if ((status.ports || []).some(function (item) { return item.listening; })) {
          return h(Badge, { tone: 'warn', text: short ? t('k154') : t('k144') });
        }
        return h(Badge, { tone: 'idle', text: t('k145') });
      }

      function renderSidebar(mode) {
        var header = h('div', { style: S.brand },
          h('div', { style: S.brandMark }, h(Icon, { name: 'cube', size: 16 })),
          h('div', { style: { minWidth: 0 } },
            h('div', { style: S.brandTitle }, t('k666')),
            h('div', { style: S.brandSub }, t('k667'))));
        var nav = h('div', { style: S.sideScroll }, NAV.map(function (item) {
          var active = view === item.id;
          var count = countsFor(item.id);
          return h('button', {
            key: item.id,
            type: 'button',
            title: t(item.labelKey),
            onClick: function () { setView(item.id); if (narrow) setSidebarOpen(false); },
            style: Object.assign({}, S.navItem, active ? S.navItemActive : {}),
          },
            h(Icon, { name: item.icon, size: 16 }),
            h('span', { style: S.navLabel }, t(item.labelKey)),
            count ? h('span', { style: S.navCount }, count) : null);
        }));
        var shim = (status && status.shim) || {};
        var activeId = (shim.active && shim.active.id) || (routerData && routerData.activeId) || '';
        var activeState = shim.activeState || (routerData && routerData.activeState) || '';
        // 侧栏计数与「服务」视图同口径：分母只算可用目标（脚本存在的），否则永远 1/5。
        var sidebarPorts = ((status && status.ports) || []).filter(function (item) { return item.available !== false; });
        var online = sidebarPorts.filter(function (item) { return item.listening; }).length;
        var total = (status && status.portsSummary) ? status.portsSummary.available : sidebarPorts.length;
        var bottom = h('div', { style: S.sideBottom },
          h('div', { style: Object.assign({}, S.cardFlat, { gap: 4, overflow: 'hidden' }) },
            // 三行结构：状态词 → 模型名（占满一行、省略、title 看全文）→ router/端口。
            // 以前把「router 在线 · <模型名>（睡眠中）」整串塞进徽标，45 字符 ≈ 270px > 190px 容器 → 溢出。
            h('div', { style: S.rowTight }, statusBadge({ short: true })),
            // 状态已经在上面那枚徽标里了，这里只放模型名（不重复"睡眠中："，也少一次截断）。
            h('div', {
              style: Object.assign({}, S.ellipsis, { fontSize: 11, color: C.faint }),
              title: activeId || t('k183'),
            }, activeId || t('k183')),
            h('div', { style: { fontSize: 11, color: C.faint, fontVariantNumeric: 'tabular-nums' } },
              'router ' + ((status && status.router && status.router.health) || '-') + t('k668') + online + '/' + total)),
          h('div', { style: S.rowTight },
            h(Btn, { label: t('k186'), small: true, icon: 'refresh', disabled: loading, onClick: refreshAll }),
            h(Btn, { label: t('k009'), small: true, onClick: function () { setView('settings'); } })));
        // 宽屏不再显窄：236 固定宽在 1600px 下只占 15%，导航标签容易挤。
        // 窄档（compact）保留 212 的紧值，避免主区被吃。
        // 侧栏宽度按**容器**算：22% 跟随面板宽度，264 封顶；窄档仍用 212 的紧值。
        // 原来用 18vw（视口），嵌在 DSH 里会相对面板偏宽。
        var style = Object.assign({}, S.sidebar, { width: compact ? 212 : 'min(264px, 22%)' });
        if (mode === 'overlay') {
          style = Object.assign(style, {
            position: 'absolute', top: 0, left: 0, bottom: 0, zIndex: 45,
            background: 'var(--dsw-alias-bg-layer-1, rgba(24,24,26,0.94))',
            boxShadow: '12px 0 28px rgba(0,0,0,0.22)',
          });
        }
        return h('aside', { key: 'sidebar', style: style }, header, nav, bottom);
      }

      function renderDrawer() {
        if (!drawer) return null;
        var title = t('k424');
        var body = null;
        if (drawer.type === 'service') { title = t('k669'); body = h(DrawerService, { app: app, data: drawer }); }
        else if (drawer.type === 'model') { title = t('k670'); body = h(DrawerModel, { app: app, data: drawer }); }
        else if (drawer.type === 'ini') { title = t('k671'); body = h(DrawerIni, { app: app }); }
        var style = Object.assign({}, S.drawer, { width: compact ? 340 : 380 });
        if (compact) {
          style = Object.assign(style, S.drawerOverlay, { width: Math.max(272, Math.min(360, width - 64)) });
        }
        return h('aside', { key: 'drawer', style: style },
          h('div', { style: S.drawerHead },
            h('div', { style: S.drawerTitle }, title),
            h('button', { type: 'button', style: S.sidebarToggle, onClick: closeDrawer, title: t('k398') }, h(Icon, { name: 'close', size: 14 }))),
          h('div', { style: S.drawerBody }, withBoundary(body)));
      }

      var titles = VIEW_TITLES[view] || VIEW_TITLES.overview;
      var children = [];
      if (narrow && sidebarOpen) {
        children.push(h('div', { key: 'mask', style: S.overlayMask, onClick: function () { setSidebarOpen(false); } }));
        children.push(renderSidebar('overlay'));
      } else {
        children.push(renderSidebar('inline'));
      }

      var toolbar = h('div', { style: Object.assign({}, S.toolbar, { padding: tiny ? '8px 10px' : '10px 16px' }) },
        narrow
          ? h('button', { type: 'button', style: S.sidebarToggle, title: t('k672'), onClick: function () { setSidebarOpen(!sidebarOpen); } }, h(Icon, { name: 'menu', size: 15 }))
          : null,
        h('div', { style: { minWidth: 0 } },
          // 视图副标题（"这页是干什么的"）是纯静态解释 → 收进「?」，标题行只留标题。
          // 窄档（tiny）本来就放不下副标题，此时不渲染气泡，避免标题被挤。
          h('div', { style: S.toolbarTitle },
            titles[0],
            (!tiny && titles[1]) ? h(Tip, { right: true }, titles[1]) : null),
          tiny ? null : null),
        h('span', { style: S.spacer }),
        run && run.running
          ? h(Badge, { tone: 'warn', text: (run.label || t('k673')) + ' · ' + (Math.max(0, now - (run.startedAt || now)) / 1000).toFixed(1) + ' s' })
          : statusBadge(),
        h(Btn, { label: t('k186'), icon: 'refresh', small: true, disabled: loading, onClick: refreshAll }),
        h('a', { href: 'http://127.0.0.1:8082/', target: '_blank', rel: 'noreferrer', style: S.link }, tiny ? 'WebUI ↗' : t('k170')));

      return h('div', { ref: rootRef, style: S.root },
        children,
        h('div', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', minHeight: 0 } },
          toolbar,
          // key 随视图变化 + lm-enter：换页时重挂载并播一次入场动画（纯 CSS，不引入状态机）。
        h('div', { key: view + ':' + I18N.lang, className: 'lm-enter', style: Object.assign({}, S.body, { padding: compact ? 12 : 16, gap: compact ? 10 : 12 }) },
            withBoundary(h('div', { style: { display: 'flex', flexDirection: 'column', gap: compact ? 10 : 12, minWidth: 0 } }, renderView())))),
        renderDrawer(),
        toast
          ? h('div', { style: S.toastWrap },
            h('div', {
              style: Object.assign({}, S.toast, {
                border: '1px solid ' + badgeToneColor(toast.tone === 'bad' ? 'bad' : toast.tone === 'warn' ? 'warn' : 'ok'),
                color: C.text,
              }),
            }, toast.text))
          : null);
    }

    // ------------------------------------------------------------------ 注册
    /** 槽位占用自检（docs/panel-shell.md §2.2）：同 id 已被别人注册时只 warn，不覆盖。 */
    function occupied(ctx, slot, field, value) {
      try {
        var entries = ctx.slots.entriesOfSlot(slot) || [];
        for (var i = 0; i < entries.length; i += 1) {
          var options = entries[i] && entries[i].options ? entries[i].options : {};
          if (options[field] === value) return true;
        }
      } catch (error) {
        /* entriesOfSlot 不可用 → 按"未占用"处理，交给注册处的 try/catch 兜底 */
      }
      return false;
    }

    function slotLabel() {
      return resolveLang(readLangPref()) === 'zh' ? '\u672c\u5730\u6a21\u578b' : 'Local models';
    }

    function applySlot(ctx) {
      // Fail soft：客户端插件抛错会把 shell 留在启动页 → 每处注册独立 try/catch。
      // 顺序：先 main（侧栏按钮 dispatch 的 key 不存在会抛错），再图标。
      try {
        if (occupied(ctx, 'main', 'key', 'llamacpp')) {
          console.warn('[llamacpp] main slot key "llamacpp" is already taken; skipping registration');
        } else {
          ctx.slots.inject('main', function () {
            return ctx.slots.register({ name: 'main', key: 'llamacpp' }, Panel);
          });
        }
      } catch (error) {
        console.warn('[llamacpp] main panel registration failed', error);
      }
      try {
        if (occupied(ctx, 'sidebar.panellist', 'id', 'llamacpp')) {
          console.warn('[llamacpp] sidebar id "llamacpp" is already taken; skipping registration');
        } else {
          ctx.slots.inject('sidebar.panellist', function () {
            return ctx.slots.register(
              { name: 'sidebar.panellist', id: 'llamacpp', order: 22, label: slotLabel() },
              function SidebarIcon(props) {
                var size = (props && props.size) || 18;
                return h(Icon, { name: 'cube', size: size });
              },
            );
          });
        }
      } catch (error) {
        console.warn('[llamacpp] sidebar icon registration failed', error);
      }
    }

    exports.name = 'llamacpp-panel';
    exports.apply = applySlot;
    // Cordis 严格注入：apply 里用到 ctx.slots 就必须声明；漏了 = 两处注册全部抛错被吞掉。
    exports.inject = ['slots'];
    return module.exports;
  },
});








