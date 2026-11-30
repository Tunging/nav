(() => {
  'use strict';

  const DATA_KEY = 'wetab-nav:data:v1';
  const SYNC_KEY = 'wetab-nav:sync:v1';
  const UI_KEY = 'wetab-nav:ui:v1';
  const API = 'https://api.github.com';

  const ENGINES = [
    { id: 'baidu', name: '百度', mark: '百', color: '#ff4d4f', url: 'https://www.baidu.com/s?wd={q}' },
    { id: 'google', name: 'Google', mark: 'G', color: '#4285f4', url: 'https://www.google.com/search?q={q}' },
    { id: 'bing', name: '必应', mark: 'B', color: '#0f7fc1', url: 'https://www.bing.com/search?q={q}' },
    { id: 'sogou', name: '搜狗', mark: '搜', color: '#ff7a00', url: 'https://www.sogou.com/web?query={q}' },
    { id: 'duckduckgo', name: 'DuckDuckGo', mark: 'D', color: '#de5833', url: 'https://duckduckgo.com/?q={q}' }
  ];

  const el = {
    wallpaper: document.getElementById('wallpaper'),
    categoryNav: document.getElementById('categoryNav'),
    board: document.getElementById('board'),
    searchForm: document.getElementById('searchForm'),
    searchInput: document.getElementById('searchInput'),
    engineBtn: document.getElementById('engineBtn'),
    engineMark: document.getElementById('engineMark'),
    engineMenu: document.getElementById('engineMenu'),
    modalRoot: document.getElementById('modalRoot'),
    toast: document.getElementById('toast'),
    importFile: document.getElementById('importFile'),
    editToggle: document.getElementById('editToggle')
  };

  let data = loadData();
  let sync = loadSync();
  let ui = loadUI();
  let syncTimer = null;
  let toastTimer = null;
  let dragId = null;

  function uid() {
    return 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeColor(value) {
    return /^#[0-9a-fA-F]{3,8}$/.test(value || '') ? value : '#5b7cfa';
  }

  function safeUrl(value) {
    if (!value) return null;
    try {
      const u = new URL(value, location.href);
      return ['http:', 'https:'].includes(u.protocol) ? u.href : null;
    } catch (_) {
      return null;
    }
  }

  function linkCard(id, name, url, mark, color, category) {
    return { id, type: 'link', category: category || 'home', cols: 1, rows: 1, title: name, url, mark, color };
  }

  function defaultData() {
    return {
      version: 1,
      engine: 'baidu',
      wallpaper: { style: 'hill', blur: 0, dim: 0.1 },
      anniversary: { title: '与 Tina 相识', date: '2020-05-20' },
      weather: { city: '北京 · 东城', temp: '15°', condition: '晴', range: '15° ~ -1°' },
      hotSearch: [
        { title: '保护好传承好利用好非物质文化遗产', url: 'https://www.baidu.com/s?wd=非物质文化遗产' },
        { title: '中国人真是“走到哪吃到哪”', url: 'https://www.baidu.com/s?wd=中国人走到哪吃到哪' },
        { title: '05后女大学生反向代购月入6万多', url: 'https://www.baidu.com/s?wd=05后女大学生反向代购' },
        { title: '圆满成功！神舟二十三号返回全记录', url: 'https://www.baidu.com/s?wd=神舟二十三号返回' },
        { title: '3名游客误入婚宴随礼300元', url: 'https://www.baidu.com/s?wd=游客误入婚宴随礼' }
      ],
      categories: [
        { id: 'home', name: '主页' },
        { id: 'office', name: 'AI办公' },
        { id: 'tools', name: '工具' },
        { id: 'shopping', name: '购物' }
      ],
      cards: [
        { id: 'anniv', type: 'anniversary', category: 'home', cols: 4, rows: 2 },
        { id: 'ai-promo', type: 'promo', style: 'promo-ai', category: 'home', cols: 2, rows: 2, title: 'WeTab AI', subtitle: '简单高效智能', cta: 'Start', url: 'https://www.wetab.link' },
        { id: 'ppt-promo', type: 'promo', style: 'promo-ppt', category: 'home', cols: 2, rows: 2, title: 'AI PPT', subtitle: 'AI一键生成PPT', cta: 'Start Now', url: 'https://www.wetab.link' },
        { id: 'hot', type: 'hot', category: 'home', cols: 2, rows: 2 },
        {
          id: 'folder', type: 'folder', category: 'home', cols: 2, rows: 2, title: '文件夹',
          items: [
            { name: '爱奇艺', mark: 'IQ', color: '#00be06', url: 'https://www.iqiyi.com' },
            { name: 'QQ', mark: 'Q', color: '#12b7f5', url: 'https://im.qq.com' },
            { name: '抖音', mark: '抖', color: '#161823', url: 'https://www.douyin.com' },
            { name: '豆包', mark: '豆', color: '#6f5cff', url: 'https://www.doubao.com' },
            { name: 'YouTube', mark: '▶', color: '#ff0033', url: 'https://www.youtube.com' },
            { name: '知乎', mark: '知', color: '#0066ff', url: 'https://www.zhihu.com' }
          ]
        },
        { id: 'writing', type: 'mini', style: 'mini-ai', category: 'home', cols: 2, rows: 1, title: 'AI写作', subtitle: '启发灵感、一键成文', url: 'https://www.wetab.link' },
        { id: 'ppt-tpl', type: 'mini', style: 'mini-ppt', category: 'home', cols: 2, rows: 1, title: 'PPT模板', subtitle: '在线编辑', url: 'https://www.wetab.link' },
        { id: 'calendar', type: 'calendar', category: 'home', cols: 2, rows: 1 },
        { id: 'xhs-tpl', type: 'mini', style: 'mini-xhs', category: 'home', cols: 2, rows: 1, title: '小红书模板', subtitle: '在线编辑', url: 'https://www.xiaohongshu.com' },
        { id: 'weather', type: 'weather', category: 'home', cols: 2, rows: 1 },
        { id: 'image-editor', type: 'mini', style: 'mini-image', category: 'home', cols: 2, rows: 1, title: '图片编辑器', subtitle: '在线图片编辑', url: 'https://www.wetab.link' },
        { id: 'mindmap', type: 'mindmap', category: 'home', cols: 2, rows: 1, title: 'AI 思维导图', subtitle: '让想法变成图片 简单好用 >>', url: 'https://www.wetab.link' },
        { id: 'pdf', type: 'pdf', category: 'home', cols: 2, rows: 1, title: 'PDF 工具箱', subtitle: '全能转换选手', url: 'https://www.wetab.link' },

        linkCard('taobao', '爱淘宝', 'https://www.taobao.com', '淘', '#ff5000'),
        linkCard('jd', '京东商城', 'https://www.jd.com', 'JD', '#e1251b'),
        linkCard('write-cat', '秘塔写作猫', 'https://xiezuocat.com', '猫', '#3d7eff'),
        linkCard('baidu', '百度', 'https://www.baidu.com', '百', '#2932e1'),
        linkCard('tmall', '天猫精选', 'https://www.tmall.com', '猫', '#ff0036'),
        linkCard('vip', '唯品会', 'https://www.vip.com', '唯', '#f1017d'),
        linkCard('gaoding', '稿定设计', 'https://www.gaoding.com', '稿', '#ff5c38'),
        linkCard('metaso', '秘塔AI搜索', 'https://metaso.cn', '秘', '#4a5bd6'),
        linkCard('ai-whirl', 'AI旋风', 'https://www.aixuanfeng.cn', 'AI', '#8b5cf6'),

        linkCard('office-writing', 'AI写作', 'https://www.wetab.link', '写', '#6f5cff', 'office'),
        linkCard('office-ppt', 'AI PPT', 'https://www.wetab.link', 'PPT', '#ff6744', 'office'),
        linkCard('office-mind', '思维导图', 'https://www.wetab.link', '图', '#36c2b8', 'office'),
        linkCard('office-doc', '腾讯文档', 'https://docs.qq.com', '文', '#1677ff', 'office'),
        linkCard('office-feishu', '飞书', 'https://www.feishu.cn', '飞', '#3370ff', 'office'),
        linkCard('office-notion', 'Notion', 'https://www.notion.so', 'N', '#111827', 'office'),
        linkCard('office-translate', 'DeepL 翻译', 'https://www.deepl.com/translator', 'D', '#0f2b5b', 'office'),
        linkCard('office-pdf', 'PDF 工具箱', 'https://www.wetab.link', 'PDF', '#2474fc', 'office'),

        linkCard('tool-github', 'GitHub', 'https://github.com', 'GH', '#24292f', 'tools'),
        linkCard('tool-chatgpt', 'ChatGPT', 'https://chatgpt.com', 'AI', '#10a37f', 'tools'),
        linkCard('tool-doubao', '豆包', 'https://www.doubao.com', '豆', '#6f5cff', 'tools'),
        linkCard('tool-metaso', '秘塔AI搜索', 'https://metaso.cn', '秘', '#4a5bd6', 'tools'),
        linkCard('tool-iqiyi', '爱奇艺', 'https://www.iqiyi.com', 'IQ', '#00be06', 'tools'),
        linkCard('tool-zhihu', '知乎', 'https://www.zhihu.com', '知', '#0066ff', 'tools'),
        linkCard('tool-weather', '中国天气', 'https://www.weather.com.cn', '天', '#3c93fc', 'tools'),
        linkCard('tool-calendar', '日历', 'https://www.timeanddate.com/calendar/', '日', '#f59e0b', 'tools'),

        linkCard('shop-taobao', '淘宝', 'https://www.taobao.com', '淘', '#ff5000', 'shopping'),
        linkCard('shop-jd', '京东', 'https://www.jd.com', 'JD', '#e1251b', 'shopping'),
        linkCard('shop-tmall', '天猫', 'https://www.tmall.com', '猫', '#ff0036', 'shopping'),
        linkCard('shop-vip', '唯品会', 'https://www.vip.com', '唯', '#f1017d', 'shopping'),
        linkCard('shop-pdd', '拼多多', 'https://www.pinduoduo.com', '拼', '#e02e24', 'shopping'),
        linkCard('shop-douyin', '抖音商城', 'https://www.douyin.com', '抖', '#161823', 'shopping'),
        linkCard('shop-suning', '苏宁易购', 'https://www.suning.com', '苏', '#ffaa00', 'shopping'),
        linkCard('shop-amazon', 'Amazon', 'https://www.amazon.com', 'a', '#ff9900', 'shopping')
      ]
    };
  }

  function normalize(raw) {
    const base = defaultData();
    if (!raw || typeof raw !== 'object') return base;
    const out = { ...base, ...raw };
    out.wallpaper = { ...base.wallpaper, ...(raw.wallpaper || {}) };
    out.anniversary = { ...base.anniversary, ...(raw.anniversary || {}) };
    out.weather = { ...base.weather, ...(raw.weather || {}) };
    out.categories = Array.isArray(raw.categories) && raw.categories.length ? raw.categories : base.categories;
    out.hotSearch = Array.isArray(raw.hotSearch) ? raw.hotSearch : base.hotSearch;
    out.cards = Array.isArray(raw.cards) ? raw.cards.map(c => ({ cols: 1, rows: 1, category: 'home', ...c })) : base.cards;
    if (!out.categories.some(c => c.id === 'home')) out.categories.unshift({ id: 'home', name: '主页' });
    out.cards.forEach(c => { if (!c.id) c.id = uid(); });
    return out;
  }

  function loadData() {
    try {
      const raw = localStorage.getItem(DATA_KEY);
      return raw ? normalize(JSON.parse(raw)) : defaultData();
    } catch (_) {
      return defaultData();
    }
  }

  function loadSync() {
    const base = { owner: 'Tunging', repo: 'nav-data', branch: 'main', path: 'data/bookmarks.json', token: '', autoSync: false, lastSync: '', lastError: '' };
    try {
      return { ...base, ...JSON.parse(localStorage.getItem(SYNC_KEY) || '{}') };
    } catch (_) {
      return base;
    }
  }

  function loadUI() {
    try {
      return { editMode: false, activeCategory: 'home', ...JSON.parse(localStorage.getItem(UI_KEY) || '{}') };
    } catch (_) {
      return { editMode: false, activeCategory: 'home' };
    }
  }

  function saveData(options) {
    localStorage.setItem(DATA_KEY, JSON.stringify(data));
    if (options && options.skipSync) return;
    if (sync.autoSync && sync.token && sync.owner && sync.repo) scheduleAutoSync();
  }

  function saveSync() {
    localStorage.setItem(SYNC_KEY, JSON.stringify(sync));
  }

  function saveUI() {
    localStorage.setItem(UI_KEY, JSON.stringify(ui));
  }

  function scheduleAutoSync() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      pushToGitHub(true).catch(() => {});
    }, 2500);
  }

  function toast(message, error) {
    clearTimeout(toastTimer);
    el.toast.textContent = message;
    el.toast.className = 'toast show' + (error ? ' error' : '');
    toastTimer = setTimeout(() => { el.toast.className = 'toast'; }, 2800);
  }

  function showModal(html, mount) {
    el.modalRoot.hidden = false;
    el.modalRoot.innerHTML = '<div class="modal-backdrop"></div><div class="modal" role="dialog" aria-modal="true">' + html + '</div>';
    el.modalRoot.querySelector('.modal-backdrop').addEventListener('click', closeModal);
    el.modalRoot.querySelectorAll('[data-close]').forEach(btn => btn.addEventListener('click', closeModal));
    if (mount) mount(el.modalRoot.querySelector('.modal'));
  }

  function closeModal() {
    el.modalRoot.hidden = true;
    el.modalRoot.innerHTML = '';
  }

  function renderWallpaper() {
    const { style, blur, dim } = data.wallpaper;
    document.body.classList.remove('style-aurora', 'style-dusk');
    if (style === 'aurora') document.body.classList.add('style-aurora');
    if (style === 'dusk') document.body.classList.add('style-dusk');
    document.documentElement.style.setProperty('--wallpaper-blur', Number(blur || 0) + 'px');
    document.documentElement.style.setProperty('--wallpaper-dim', Number(dim || 0));
  }

  function renderEngine() {
    const engine = ENGINES.find(e => e.id === data.engine) || ENGINES[0];
    el.engineMark.textContent = engine.mark;
    el.engineMark.style.background = 'linear-gradient(135deg, ' + engine.color + ', rgba(0,0,0,.45))';
    el.engineMenu.innerHTML = ENGINES.map(e =>
      '<button type="button" data-engine="' + esc(e.id) + '" class="' + (e.id === engine.id ? 'active' : '') + '">' +
      '<span class="dot" style="background:' + esc(e.color) + '">' + esc(e.mark) + '</span>' + esc(e.name) + '</button>'
    ).join('');
  }

  function renderCategories() {
    el.categoryNav.innerHTML = data.categories.map(c =>
      '<button type="button" data-category="' + esc(c.id) + '" class="' + (c.id === ui.activeCategory ? 'active' : '') + '">' + esc(c.name) + '</button>'
    ).join('');
  }

  function daysSince(dateStr) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '');
    if (!match) return 0;
    const then = Date.UTC(+match[1], +match[2] - 1, +match[3]);
    const now = new Date();
    const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.max(0, Math.floor((today - then) / 86400000));
  }

  function cardOps(card) {
    if (!ui.editMode) return '';
    return '<div class="card-ops">' +
      '<button type="button" data-op="edit" title="编辑">✎</button>' +
      '<button type="button" data-op="delete" title="删除">×</button>' +
      '</div>';
  }

  function cardInner(card) {
    switch (card.type) {
      case 'anniversary': {
        const info = data.anniversary;
        const parts = String(info.date || '').split('-');
        const dateText = parts.length === 3 ? parts[0] + '年' + Number(parts[1]) + '月' + Number(parts[2]) + '日' : info.date;
        return '<div class="anniversary-inner">' +
          '<h2>' + esc(info.title) + '</h2>' +
          '<div><div class="anniversary-count"><strong>' + daysSince(info.date).toLocaleString('zh-CN') + '</strong><span>天</span></div>' +
          '<div class="anniversary-date">' + esc(dateText) + '</div></div>' +
          '</div>' +
          '<div class="anniversary-clock"><div class="clock-time" data-clock>--:--</div></div>';
      }
      case 'promo':
        return '<h3>' + esc(card.title) + '</h3><p>' + esc(card.subtitle) + '</p><span class="promo-cta">' + esc(card.cta || 'Start') + '</span>';
      case 'hot':
        return '<div class="hot-head"><strong>百度</strong><span>热搜 ‹ ›</span></div>' +
          '<ol class="hot-list">' + data.hotSearch.slice(0, 5).map((h, i) =>
            '<li data-hot-url="' + esc(h.url || '') + '"><i>' + (i + 1) + '</i><span>' + esc(h.title) + '</span></li>'
          ).join('') + '</ol>';
      case 'folder':
        return '<div class="folder-head"><strong>' + esc(card.title || '文件夹') + '</strong><span>' + (card.items || []).length + ' 个应用</span></div>' +
          '<div class="folder-grid">' + (card.items || []).map(item =>
            '<div class="folder-app" data-app-url="' + esc(item.url || '') + '"><i style="background:' + safeColor(item.color) + '">' + esc(item.mark) + '</i><span>' + esc(item.name) + '</span></div>'
          ).join('') + '</div>';
      case 'mini':
        return '<h3>' + esc(card.title) + '</h3><p>' + esc(card.subtitle) + '</p><span class="mini-tag">' + esc(card.title) + '</span>';
      case 'calendar': {
        const now = new Date();
        const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
        return '<div class="calendar-top"><strong>' + now.getDate() + '</strong><span>' + weekdays[now.getDay()] + '</span></div>' +
          '<div class="calendar-meta">' + now.getFullYear() + '年' + (now.getMonth() + 1) + '月</div>';
      }
      case 'weather': {
        const w = data.weather;
        return '<div class="weather-top"><strong>' + esc(w.temp) + '</strong><span>' + esc(w.condition) + '</span></div>' +
          '<div class="weather-meta">' + esc(w.city) + ' · ' + esc(w.range) + '</div>';
      }
      case 'mindmap':
      case 'pdf':
        return '<h3>' + esc(card.title) + '</h3><p>' + esc(card.subtitle) + '</p>';
      case 'link':
      default:
        return '<div class="link-icon" style="--icon-color:' + safeColor(card.color) + '">' + esc(card.mark || (card.title || '?').slice(0, 1)) + '</div>' +
          '<div class="link-label">' + esc(card.title) + '</div>';
    }
  }

  function renderBoard() {
    const cards = data.cards.filter(c => c.category === ui.activeCategory);
    el.board.innerHTML = cards.map(card => {
      const classes = ['card', 'card--' + card.type, card.style || ''].filter(Boolean).join(' ');
      return '<div class="' + esc(classes) + '" data-id="' + esc(card.id) + '" data-cols="' + Number(card.cols || 1) + '" data-rows="' + Number(card.rows || 1) + '"' +
        ' style="--cols:' + Number(card.cols || 1) + ';--rows:' + Number(card.rows || 1) + '"' +
        (ui.editMode ? ' draggable="true"' : '') + '>' +
        cardOps(card) + cardInner(card) + '</div>';
    }).join('');
    document.body.classList.toggle('edit-mode', ui.editMode);
    el.editToggle.classList.toggle('active', ui.editMode);
    updateClock();
  }

  function renderAll() {
    renderWallpaper();
    renderEngine();
    renderCategories();
    renderBoard();
    updateSyncStatus();
  }

  function updateClock() {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    document.querySelectorAll('[data-clock]').forEach(node => { node.textContent = hh + ':' + mm; });
    document.querySelectorAll('.anniversary-clock').forEach(node => {
      node.style.setProperty('--hour-angle', ((now.getHours() % 12) * 30 + now.getMinutes() * .5) + 'deg');
      node.style.setProperty('--minute-angle', (now.getMinutes() * 6) + 'deg');
    });
  }

  function updateSyncStatus(text, kind) {
    const node = document.getElementById('syncStatus');
    if (!node) return;
    if (text) {
      node.textContent = text;
      node.className = 'status' + (kind ? ' ' + kind : '');
      return;
    }
    const when = sync.lastSync ? new Date(sync.lastSync).toLocaleString('zh-CN') : '从未同步';
    node.textContent = '仓库：' + (sync.owner || '?') + '/' + (sync.repo || '?') + ' · 分支：' + (sync.branch || '?') +
      ' · 路径：' + (sync.path || '?') + '\n上次同步：' + when + (sync.lastError ? ' · 最近错误：' + sync.lastError : '');
    node.className = 'status' + (sync.lastError ? ' error' : '');
  }

  function b64encode(str) {
    const bytes = new TextEncoder().encode(str);
    let binary = '';
    bytes.forEach(b => { binary += String.fromCharCode(b); });
    return btoa(binary);
  }

  function b64decode(str) {
    const binary = atob(String(str).replace(/\s/g, ''));
    const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }

  function encodePath(path) {
    return String(path || '').split('/').filter(Boolean).map(encodeURIComponent).join('/');
  }

  async function ghFetch(path, options) {
    if (!sync.token) throw new Error('请先在设置中填写 GitHub Token');
    const opts = options || {};
    const response = await fetch(API + path, {
      method: opts.method || 'GET',
      headers: {
        Authorization: 'Bearer ' + sync.token,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json'
      },
      body: opts.body
    });
    if (!response.ok) {
      let message = '';
      try { message = (await response.json()).message || ''; } catch (_) { /* ignore */ }
      throw new Error('GitHub API ' + response.status + (message ? '：' + message : ''));
    }
    return response.json();
  }

  async function pushToGitHub(auto) {
    if (!sync.owner || !sync.repo || !sync.path) throw new Error('请先完善仓库、分支和文件路径');
    const path = '/repos/' + encodeURIComponent(sync.owner) + '/' + encodeURIComponent(sync.repo) + '/contents/' + encodePath(sync.path);
    let sha;
    try {
      const existing = await ghFetch(path + '?ref=' + encodeURIComponent(sync.branch || 'main'));
      sha = existing.sha;
    } catch (err) {
      if (!/404/.test(err.message)) throw err;
    }
    const body = {
      message: 'chore: sync nav data ' + new Date().toISOString(),
      content: b64encode(JSON.stringify(data, null, 2)),
      branch: sync.branch || 'main'
    };
    if (sha) body.sha = sha;
    await ghFetch(path, { method: 'PUT', body: JSON.stringify(body) });
    sync.lastSync = new Date().toISOString();
    sync.lastError = '';
    saveSync();
    updateSyncStatus();
    toast(auto ? '已自动同步到 GitHub' : '已同步到 GitHub');
  }

  async function pullFromGitHub() {
    if (!sync.owner || !sync.repo || !sync.path) throw new Error('请先完善仓库、分支和文件路径');
    const path = '/repos/' + encodeURIComponent(sync.owner) + '/' + encodeURIComponent(sync.repo) + '/contents/' + encodePath(sync.path) +
      '?ref=' + encodeURIComponent(sync.branch || 'main');
    const file = await ghFetch(path);
    const parsed = normalize(JSON.parse(b64decode(file.content)));
    if (!window.confirm('从 GitHub 拉取会覆盖当前浏览器中的本地数据，确定继续吗？')) return;
    data = parsed;
    saveData({ skipSync: true });
    renderAll();
    toast('已从 GitHub 拉取数据');
  }

  function exportData() {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'nav-data-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('已导出 JSON 备份');
  }

  function openSettings() {
    const engines = ENGINES.map(e => '<option value="' + esc(e.id) + '"' + (e.id === data.engine ? ' selected' : '') + '>' + esc(e.name) + '</option>').join('');
    const styles = [['hill', '山谷日落（默认）'], ['aurora', '极光渐变'], ['dusk', '黄昏渐变']]
      .map(([id, name]) => '<option value="' + id + '"' + (id === data.wallpaper.style ? ' selected' : '') + '>' + name + '</option>').join('');
    const hotText = data.hotSearch.map(h => h.title + (h.url ? '|' + h.url : '')).join('\n');

    showModal(
      '<div class="modal-head"><div><h2>设置与 GitHub 同步</h2><p class="sub">所有导航数据默认保存在当前浏览器本地，可按需同步到你的 GitHub 仓库。</p></div>' +
      '<button class="close-x" type="button" data-close aria-label="关闭">×</button></div>' +
      '<form id="settingsForm">' +
      '<div class="section"><h3>常规</h3><div class="grid2">' +
      '<div class="field"><label>搜索引擎</label><select name="engine">' + engines + '</select></div>' +
      '<div class="field"><label>壁纸风格</label><select name="wallpaperStyle">' + styles + '</select></div>' +
      '<div class="field"><label>壁纸模糊（px）</label><input name="blur" type="number" min="0" max="20" value="' + Number(data.wallpaper.blur || 0) + '"></div>' +
      '<div class="field"><label>遮罩深浅（0 - 0.6）</label><input name="dim" type="number" min="0" max="0.6" step="0.05" value="' + Number(data.wallpaper.dim || 0) + '"></div>' +
      '</div></div>' +
      '<div class="section"><h3>组件内容</h3><div class="grid2">' +
      '<div class="field"><label>纪念日标题</label><input name="annivTitle" value="' + esc(data.anniversary.title) + '"></div>' +
      '<div class="field"><label>纪念日日期（YYYY-MM-DD）</label><input name="annivDate" value="' + esc(data.anniversary.date) + '"></div>' +
      '<div class="field"><label>天气城市</label><input name="city" value="' + esc(data.weather.city) + '"></div>' +
      '<div class="field"><label>天气（温度 / 状况 / 范围，用空格分隔）</label><input name="weather" value="' + esc(data.weather.temp + ' ' + data.weather.condition + ' ' + data.weather.range) + '"></div>' +
      '<div class="field full"><label>百度热搜（每行一条，可用 标题|网址 指定链接）</label><textarea name="hot">' + esc(hotText) + '</textarea></div>' +
      '</div></div>' +
      '<div class="section"><h3>GitHub 同步</h3><div class="grid2">' +
      '<div class="field"><label>仓库所有者</label><input name="owner" value="' + esc(sync.owner) + '" placeholder="Tunging"></div>' +
      '<div class="field"><label>仓库名</label><input name="repo" value="' + esc(sync.repo) + '" placeholder="nav-data"></div>' +
      '<div class="field"><label>分支</label><input name="branch" value="' + esc(sync.branch) + '" placeholder="main"></div>' +
      '<div class="field"><label>数据文件路径</label><input name="path" value="' + esc(sync.path) + '" placeholder="data/bookmarks.json"></div>' +
      '<div class="field full"><label>Personal Access Token</label><input name="token" type="password" value="' + esc(sync.token) + '" placeholder="ghp_... / github_pat_..." autocomplete="off"></div>' +
      '</div>' +
      '<p class="hint">推荐使用 Fine-grained token，仅授权目标仓库的 <b>Contents: Read and write</b>。<a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">前往 GitHub 创建 Token</a>。Token 只保存在本浏览器 localStorage，并仅发送给 api.github.com。</p>' +
      '<label class="field-check" style="margin-top:10px"><input type="checkbox" name="autoSync"' + (sync.autoSync ? ' checked' : '') + '> 本地数据变化时自动同步（防抖 2.5 秒）</label>' +
      '<div id="syncStatus" class="status"></div>' +
      '<div class="actions">' +
      '<button type="button" class="btn btn-primary" data-sync="push">保存到 GitHub</button>' +
      '<button type="button" class="btn" data-sync="pull">从 GitHub 拉取</button>' +
      '<button type="button" class="btn" data-action="export">导出 JSON</button>' +
      '<button type="button" class="btn" data-action="import">导入 JSON</button>' +
      '<button type="button" class="btn btn-danger" data-action="reset">恢复默认</button>' +
      '</div></div>' +
      '<div class="actions"><button type="submit" class="btn btn-primary">保存设置</button><button type="button" class="btn" data-close>取消</button></div>' +
      '</form>'
    );

    updateSyncStatus();

    const form = document.getElementById('settingsForm');
    form.addEventListener('submit', event => {
      event.preventDefault();
      const fd = new FormData(form);
      data.engine = String(fd.get('engine') || 'baidu');
      data.wallpaper.style = String(fd.get('wallpaperStyle') || 'hill');
      data.wallpaper.blur = Math.min(20, Math.max(0, Number(fd.get('blur')) || 0));
      data.wallpaper.dim = Math.min(.6, Math.max(0, Number(fd.get('dim')) || 0));
      data.anniversary.title = String(fd.get('annivTitle') || '纪念日');
      data.anniversary.date = String(fd.get('annivDate') || '2020-05-20');
      const weatherParts = String(fd.get('weather') || '').trim().split(/\s+/);
      data.weather = {
        city: String(fd.get('city') || ''),
        temp: weatherParts[0] || '15°',
        condition: weatherParts[1] || '晴',
        range: weatherParts.slice(2).join(' ') || ''
      };
      data.hotSearch = String(fd.get('hot') || '').split('\n').map(line => line.trim()).filter(Boolean).map(line => {
        const parts = line.split('|');
        return { title: parts[0].trim(), url: (parts[1] || '').trim() || 'https://www.baidu.com/s?wd=' + encodeURIComponent(parts[0].trim()) };
      });
      sync.owner = String(fd.get('owner') || '').trim();
      sync.repo = String(fd.get('repo') || '').trim();
      sync.branch = String(fd.get('branch') || 'main').trim();
      sync.path = String(fd.get('path') || '').trim();
      sync.token = String(fd.get('token') || '').trim();
      sync.autoSync = fd.has('autoSync');
      saveData();
      saveSync();
      renderAll();
      closeModal();
      toast('设置已保存');
    });

    form.querySelectorAll('[data-sync]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const fd = new FormData(form);
        sync.owner = String(fd.get('owner') || '').trim();
        sync.repo = String(fd.get('repo') || '').trim();
        sync.branch = String(fd.get('branch') || 'main').trim();
        sync.path = String(fd.get('path') || '').trim();
        sync.token = String(fd.get('token') || '').trim();
        saveSync();
        btn.disabled = true;
        try {
          if (btn.dataset.sync === 'push') {
            await pushToGitHub(false);
            updateSyncStatus('同步成功：' + new Date().toLocaleString('zh-CN'), 'ok');
          } else {
            await pullFromGitHub();
            updateSyncStatus('拉取成功：' + new Date().toLocaleString('zh-CN'), 'ok');
          }
        } catch (err) {
          sync.lastError = err.message;
          saveSync();
          updateSyncStatus(err.message, 'error');
          toast(err.message, true);
        } finally {
          btn.disabled = false;
        }
      });
    });

    form.querySelector('[data-action="export"]').addEventListener('click', exportData);
    form.querySelector('[data-action="import"]').addEventListener('click', () => el.importFile.click());
    form.querySelector('[data-action="reset"]').addEventListener('click', () => {
      if (!window.confirm('恢复默认会清空当前浏览器的所有自定义数据，确定继续吗？')) return;
      data = defaultData();
      saveData();
      renderAll();
      closeModal();
      toast('已恢复默认数据');
    });
  }

  function openCardDialog(id) {
    const card = id ? data.cards.find(c => c.id === id) : null;
    const value = key => esc(card && card[key] != null ? card[key] : '');
    const options = [['link', '普通网址'], ['promo', '推广大卡片'], ['mini', '横向小卡片'], ['folder', '应用文件夹'], ['hot', '百度热搜'], ['anniversary', '纪念日'], ['calendar', '日历'], ['weather', '天气'], ['mindmap', '思维导图'], ['pdf', 'PDF 工具箱']]
      .map(([v, name]) => '<option value="' + v + '"' + (card && card.type === v ? ' selected' : '') + '>' + name + '</option>').join('');
    const categoryOptions = data.categories.map(c => '<option value="' + esc(c.id) + '"' + ((card ? card.category : ui.activeCategory) === c.id ? ' selected' : '') + '>' + esc(c.name) + '</option>').join('');

    showModal(
      '<div class="modal-head"><div><h2>' + (card ? '编辑卡片' : '添加卡片') + '</h2><p class="sub">数据仅保存在本地，可在设置中同步到 GitHub。</p></div>' +
      '<button class="close-x" type="button" data-close aria-label="关闭">×</button></div>' +
      '<form id="cardForm"><div class="grid2">' +
      '<div class="field"><label>类型</label><select name="type">' + options + '</select></div>' +
      '<div class="field"><label>所属分类</label><select name="category">' + categoryOptions + '</select></div>' +
      '<div class="field"><label>标题</label><input name="title" value="' + value('title') + '" placeholder="例如：GitHub"></div>' +
      '<div class="field"><label>描述 / 副标题</label><input name="subtitle" value="' + value('subtitle') + '"></div>' +
      '<div class="field full"><label>网址</label><input name="url" value="' + value('url') + '" placeholder="https://..."></div>' +
      '<div class="field"><label>图标文字</label><input name="mark" value="' + value('mark') + '" placeholder="GH"></div>' +
      '<div class="field"><label>图标颜色（#RRGGBB）</label><input name="color" value="' + value('color') + '" placeholder="#5b7cfa"></div>' +
      '<div class="field"><label>宽度（1 / 2 / 4 格）</label><select name="cols">' + [1, 2, 4].map(n => '<option value="' + n + '"' + ((card ? card.cols : 1) === n ? ' selected' : '') + '>' + n + '</option>').join('') + '</select></div>' +
      '<div class="field"><label>高度（1 / 2 格）</label><select name="rows">' + [1, 2].map(n => '<option value="' + n + '"' + ((card ? card.rows : 1) === n ? ' selected' : '') + '>' + n + '</option>').join('') + '</select></div>' +
      '</div><div class="actions"><button type="submit" class="btn btn-primary">保存卡片</button><button type="button" class="btn" data-close>取消</button></div></form>'
    );

    const form = document.getElementById('cardForm');
    form.addEventListener('submit', event => {
      event.preventDefault();
      const fd = new FormData(form);
      const updates = {
        type: String(fd.get('type')),
        category: String(fd.get('category')),
        title: String(fd.get('title') || '').trim(),
        subtitle: String(fd.get('subtitle') || '').trim(),
        url: String(fd.get('url') || '').trim(),
        mark: String(fd.get('mark') || '').trim(),
        color: safeColor(String(fd.get('color') || '')),
        cols: Number(fd.get('cols')) || 1,
        rows: Number(fd.get('rows')) || 1
      };
      if (card) Object.assign(card, updates);
      else data.cards.push({ id: uid(), ...updates });
      saveData();
      ui.activeCategory = updates.category;
      saveUI();
      renderCategories();
      renderBoard();
      closeModal();
      toast(card ? '卡片已更新' : '卡片已添加');
    });
  }

  function openCard(url) {
    const target = safeUrl(url);
    if (!target) return;
    window.open(target, '_blank', 'noopener,noreferrer');
  }

  function initEvents() {
    el.searchForm.addEventListener('submit', event => {
      event.preventDefault();
      const q = el.searchInput.value.trim();
      if (!q) return;
      const engine = ENGINES.find(e => e.id === data.engine) || ENGINES[0];
      window.open(engine.url.replace('{q}', encodeURIComponent(q)), '_blank', 'noopener,noreferrer');
    });

    el.engineBtn.addEventListener('click', event => {
      event.stopPropagation();
      el.engineMenu.hidden = !el.engineMenu.hidden;
    });
    el.engineMenu.addEventListener('click', event => {
      const btn = event.target.closest('[data-engine]');
      if (!btn) return;
      data.engine = btn.dataset.engine;
      saveData();
      renderEngine();
      el.engineMenu.hidden = true;
    });
    document.addEventListener('click', event => {
      if (!el.engineMenu.hidden && !event.target.closest('#engineMenu') && !event.target.closest('#engineBtn')) {
        el.engineMenu.hidden = true;
      }
    });

    el.categoryNav.addEventListener('click', event => {
      const btn = event.target.closest('[data-category]');
      if (!btn) return;
      ui.activeCategory = btn.dataset.category;
      saveUI();
      renderCategories();
      renderBoard();
    });

    el.board.addEventListener('click', event => {
      const opBtn = event.target.closest('[data-op]');
      const cardEl = event.target.closest('.card');
      if (!cardEl) return;
      const card = data.cards.find(c => c.id === cardEl.dataset.id);
      if (!card) return;
      if (opBtn) {
        event.stopPropagation();
        if (opBtn.dataset.op === 'edit') openCardDialog(card.id);
        if (opBtn.dataset.op === 'delete') {
          if (!window.confirm('确定删除「' + (card.title || card.type) + '」吗？')) return;
          data.cards = data.cards.filter(c => c.id !== card.id);
          saveData();
          renderBoard();
          toast('卡片已删除');
        }
        return;
      }
      const hot = event.target.closest('[data-hot-url]');
      if (hot) { openCard(hot.dataset.hotUrl); return; }
      const app = event.target.closest('[data-app-url]');
      if (app) { openCard(app.dataset.appUrl); return; }
      openCard(card.url);
    });

    el.board.addEventListener('dragstart', event => {
      if (!ui.editMode) return;
      const cardEl = event.target.closest('.card');
      if (!cardEl) return;
      dragId = cardEl.dataset.id;
      cardEl.classList.add('dragging');
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });
    el.board.addEventListener('dragover', event => {
      if (ui.editMode && dragId) event.preventDefault();
    });
    el.board.addEventListener('drop', event => {
      if (!ui.editMode || !dragId) return;
      const target = event.target.closest('.card');
      if (!target || target.dataset.id === dragId) return;
      event.preventDefault();
      const from = data.cards.findIndex(c => c.id === dragId);
      const to = data.cards.findIndex(c => c.id === target.dataset.id);
      if (from < 0 || to < 0) return;
      const [moved] = data.cards.splice(from, 1);
      data.cards.splice(to, 0, moved);
      saveData();
      renderBoard();
    });
    el.board.addEventListener('dragend', () => {
      dragId = null;
      el.board.querySelectorAll('.dragging').forEach(n => n.classList.remove('dragging'));
    });

    document.getElementById('settingsBtn').addEventListener('click', openSettings);
    document.getElementById('avatarBtn').addEventListener('click', openSettings);
    document.getElementById('dockCheck').addEventListener('click', openSettings);
    document.getElementById('dockApps').addEventListener('click', () => {
      ui.editMode = !ui.editMode;
      saveUI();
      renderBoard();
      toast(ui.editMode ? '已进入编辑模式，可拖拽排序或修改卡片' : '已退出编辑模式');
    });
    document.getElementById('dockAdd').addEventListener('click', () => openCardDialog());
    document.getElementById('dockBottomAdd').addEventListener('click', () => openCardDialog());
    el.editToggle.addEventListener('click', () => {
      ui.editMode = !ui.editMode;
      saveUI();
      renderBoard();
      toast(ui.editMode ? '已进入编辑模式，可拖拽排序或修改卡片' : '已退出编辑模式');
    });

    el.importFile.addEventListener('change', () => {
      const file = el.importFile.files && el.importFile.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = normalize(JSON.parse(String(reader.result)));
          if (!window.confirm('导入会覆盖当前浏览器中的本地数据，确定继续吗？')) return;
          data = parsed;
          saveData({ skipSync: true });
          renderAll();
          toast('已导入数据');
        } catch (err) {
          toast('导入失败：JSON 格式不正确', true);
        }
        el.importFile.value = '';
      };
      reader.readAsText(file);
    });

    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !el.modalRoot.hidden) closeModal();
      if (event.key === '/' && el.modalRoot.hidden && document.activeElement !== el.searchInput) {
        event.preventDefault();
        el.searchInput.focus();
      }
    });
  }

  function init() {
    if (!localStorage.getItem(DATA_KEY)) saveData({ skipSync: true });
    renderAll();
    initEvents();
    updateClock();
    setInterval(updateClock, 30000);
  }

  init();
})();
