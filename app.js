(() => {
  'use strict';

  const DATA_KEY = 'wetab-nav:data:v1';
  const UI_KEY = 'wetab-nav:ui:v1';
  const API_STORAGE_KEY = 'wetab-nav:api:v1';
  const DIRTY_KEY = 'wetab-nav:dirty:v1';
  const DEFAULT_API_BASE = 'https://api.dvwwork.xyz';
  const LEGACY_API_BASE = 'https://nav-api.nav-dvw.workers.dev';

  const ENGINES = [
    { id: 'baidu', name: '百度', mark: '百', color: '#ff4d4f', url: 'https://www.baidu.com/s?wd={q}' },
    { id: 'google', name: 'Google', mark: 'G', color: '#4285f4', url: 'https://www.google.com/search?q={q}' },
    { id: 'bing', name: '必应', mark: 'B', color: '#0f7fc1', url: 'https://www.bing.com/search?q={q}' },
    { id: 'sogou', name: '搜狗', mark: '搜', color: '#ff7a00', url: 'https://www.sogou.com/web?query={q}' },
    { id: 'duckduckgo', name: 'DuckDuckGo', mark: 'D', color: '#de5833', url: 'https://duckduckgo.com/?q={q}' }
  ];

  const el = {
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
    editToggle: document.getElementById('editToggle'),
    mobileEdit: document.getElementById('mobileEdit'),
    tabbar: document.getElementById('tabbar'),
    boardScroll: document.getElementById('boardScroll'),
    contextMenu: document.getElementById('contextMenu'),
    syncBadge: document.getElementById('syncBadge')
  };

  let data = loadData();
  let ui = loadUI();
  let api = loadApi();
  let dataDirty = loadDirty();
  // 首屏等 D1 结果：没有本地缓存时不先刷一版演示数据，避免「演示 → D1」跳变
  let boardPending = false;
  let pendingGuard = null;
  // 未登录时只在第一次保存失败时提醒一次，不要每改一下就弹
  let offlineNotified = false;
  // 当前弹的是不是「带动作」的提示（这种提示不能被普通提示覆盖）
  let toastHasAction = false;
  let pendingImportPush = false;
  let apiTimer = null;
  let toastTimer = null;
  let dragId = null;

  // ===== 实时小组件：打开页面就抓一次，失败则退回卡片里配置的内容 =====
  const WIDGET_KEY = 'wetab-nav:widgets:v1';
  const GEO_KEY = 'wetab-nav:geo:v1';
  const WIDGET_TTL = { weather: 20 * 60e3, hot: 5 * 60e3, quote: 30 * 60e3 };
  const WMO_TEXT = {
    0: '晴', 1: '少云', 2: '多云', 3: '阴', 45: '雾', 48: '雾凇',
    51: '毛毛雨', 53: '毛毛雨', 55: '毛毛雨', 56: '冻雨', 57: '冻雨',
    61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '冻雨',
    71: '小雪', 73: '中雪', 75: '大雪', 77: '米雪',
    80: '阵雨', 81: '阵雨', 82: '强阵雨', 85: '阵雪', 86: '阵雪',
    95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '雷阵雨伴冰雹'
  };

  let widgets = loadWidgets();
  let widgetGeo = loadGeo();
  let widgetTimer = null;
  let firstWidgetRefresh = true;
  const widgetBusy = { weather: false, hot: false, quote: false };

  function loadWidgets() {
    const out = { weather: null, hot: null, quote: null };
    try {
      const raw = storageGet(WIDGET_KEY);
      if (!raw) return out;
      const parsed = JSON.parse(raw) || {};
      ['weather', 'hot', 'quote'].forEach(key => {
        const item = parsed[key];
        if (item && typeof item.ts === 'number' && item.data) out[key] = { ts: item.ts, data: item.data };
      });
    } catch (_) { /* 坏数据就当没有，下次重新抓 */ }
    return out;
  }

  function saveWidgets() {
    storageSet(WIDGET_KEY, JSON.stringify(widgets));
  }

  function loadGeo() {
    try {
      const parsed = JSON.parse(storageGet(GEO_KEY) || 'null');
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) { return {}; }
  }

  async function fetchJson(url, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs || 8000);
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function geocodeCity(city) {
    if (widgetGeo[city]) return widgetGeo[city];
    const payload = await fetchJson('https://geocoding-api.open-meteo.com/v1/search?count=1&language=zh&format=json&name=' + encodeURIComponent(city));
    const first = payload && Array.isArray(payload.results) ? payload.results[0] : null;
    if (!first) throw new Error('没有找到城市：' + city);
    const geo = { lat: first.latitude, lon: first.longitude, name: first.name };
    widgetGeo[city] = geo;
    storageSet(GEO_KEY, JSON.stringify(widgetGeo));
    return geo;
  }

  async function ensureWeather() {
    // 允许「北京 · 东城」这种写法：地理编码只认城市名
    const city = String(data.weather.city || '').split(/[·,，]/)[0].trim();
    if (!city || widgetBusy.weather) return;
    const cached = widgets.weather;
    if (cached && cached.data && cached.data.city === city && Date.now() - cached.ts < WIDGET_TTL.weather) return;
    widgetBusy.weather = true;
    try {
      const geo = await geocodeCity(city);
      const payload = await fetchJson('https://api.open-meteo.com/v1/forecast?latitude=' + geo.lat + '&longitude=' + geo.lon +
        '&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1');
      const current = payload.current || {};
      const daily = payload.daily || {};
      const temp = Math.round(Number(current.temperature_2m));
      if (!Number.isFinite(temp)) throw new Error('天气数据无效');
      const max = Math.round(Number((daily.temperature_2m_max || [])[0]));
      const min = Math.round(Number((daily.temperature_2m_min || [])[0]));
      widgets.weather = {
        ts: Date.now(),
        data: {
          city: geo.name || city,
          temp: temp + '°',
          condition: WMO_TEXT[Number(current.weather_code)] || '',
          range: Number.isFinite(max) && Number.isFinite(min) ? max + '° ~ ' + min + '°' : ''
        }
      };
      saveWidgets();
      paintWidget('weather');
    } catch (error) {
      console.warn('天气获取失败，继续显示手动配置', error);
    } finally {
      widgetBusy.weather = false;
    }
  }

  async function ensureHot() {
    if (!api.baseUrl || widgetBusy.hot) return;
    const cached = widgets.hot;
    if (cached && Array.isArray(cached.data) && Date.now() - cached.ts < WIDGET_TTL.hot) return;
    widgetBusy.hot = true;
    try {
      const payload = await fetchJson(api.baseUrl.replace(/\/$/, '') + '/api/widget/hot');
      const items = (Array.isArray(payload.items) ? payload.items : [])
        .filter(item => item && typeof item.title === 'string' && item.title.trim())
        .slice(0, 10)
        .map(item => {
          const title = item.title.trim();
          return { title, url: safeUrl(item.url) || 'https://www.baidu.com/s?wd=' + encodeURIComponent(title) };
        });
      if (!items.length) throw new Error('热搜为空');
      widgets.hot = { ts: Date.now(), data: items };
      saveWidgets();
      paintWidget('hot');
    } catch (error) {
      console.warn('热搜获取失败，继续显示配置的列表', error);
    } finally {
      widgetBusy.hot = false;
    }
  }

  async function ensureQuote(force) {
    if (widgetBusy.quote) return;
    const cached = widgets.quote;
    if (!force && cached && cached.data && Date.now() - cached.ts < WIDGET_TTL.quote) return;
    widgetBusy.quote = true;
    try {
      const payload = await fetchJson('https://v1.hitokoto.cn/?encode=json&c=k');
      const text = String(payload.hitokoto || '').trim();
      if (!text) throw new Error('空内容');
      widgets.quote = {
        ts: Date.now(),
        data: { text, from: String(payload.from || payload.from_who || '').trim() }
      };
      saveWidgets();
      paintWidget('quote');
    } catch (error) {
      console.warn('一言获取失败', error);
    } finally {
      widgetBusy.quote = false;
    }
  }

  function weatherInner() {
    const live = widgets.weather && widgets.weather.data;
    const w = live || data.weather;
    const city = String(w.city || '').trim();
    const meta = city
      ? [city, w.range, live ? '实时' : ''].filter(Boolean).join(' · ')
      : '未设置城市 · 在设置里填写';
    return '<div class="weather-top"><strong>' + esc(w.temp || '--') + '</strong><span>' + esc(w.condition || '') + '</span></div>' +
      '<div class="weather-meta">' + esc(meta) + '</div>';
  }

  function hotInner() {
    const live = widgets.hot && Array.isArray(widgets.hot.data) && widgets.hot.data.length ? widgets.hot.data : null;
    const items = live || data.hotSearch;
    return '<div class="hot-head"><strong>百度热搜</strong>' + (live ? '<span class="live-chip">实时</span>' : '') + '</div>' +
      '<ol class="hot-list">' + items.slice(0, 5).map((h, i) =>
        '<li tabindex="0" role="button" aria-label="打开热搜：' + esc(h.title) + '" data-hot-url="' + esc(h.url || '') + '"><i>' + (i + 1) + '</i><span>' + esc(h.title) + '</span></li>'
      ).join('') + '</ol>';
  }

  function quoteInner() {
    const quote = widgets.quote && widgets.quote.data;
    if (!quote || !quote.text) return '<div class="quote-text quote-loading">正在获取…</div>';
    return '<div class="quote-text">' + esc(quote.text) + '</div>' +
      (quote.from ? '<div class="quote-from">— ' + esc(quote.from) + '</div>' : '');
  }

  function paintWidget(type) {
    const nodes = document.querySelectorAll('#board [data-widget="' + type + '"]');
    if (!nodes.length) return;
    const html = type === 'weather' ? weatherInner() : type === 'hot' ? hotInner() : quoteInner();
    nodes.forEach(node => { node.innerHTML = html; });
  }

  function scheduleWidgetRefresh() {
    clearTimeout(widgetTimer);
    widgetTimer = setTimeout(refreshWidgets, 80);
  }

  function refreshWidgets() {
    const types = new Set(data.cards.filter(c => c.category === ui.activeCategory).map(c => c.type));
    if (types.has('weather')) ensureWeather();
    if (types.has('hot')) ensureHot();
    // 一言每次打开页面都换一条：缓存只用来让首屏先有内容
    if (types.has('quote')) ensureQuote(firstWidgetRefresh);
    firstWidgetRefresh = false;
  }

  function storageGet(key) {
    try { return localStorage.getItem(key); } catch (_) { return null; }
  }

  function storageSet(key, value) {
    try { localStorage.setItem(key, value); } catch (_) { /* 存储被禁用时仅保留内存态 */ }
  }

  function loadDirty() {
    return storageGet(DIRTY_KEY) === '1';
  }

  function markDirty(next) {
    dataDirty = Boolean(next);
    storageSet(DIRTY_KEY, dataDirty ? '1' : '0');
  }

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

  const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

  function safeColor(value) {
    return HEX_COLOR.test(String(value || '').trim()) ? String(value).trim() : '#5b7cfa';
  }

  // 无协议输入（如 example.com、localhost:3000）按 https 处理，其他协议一律拒绝
  function safeUrl(value) {
    const raw = String(value == null ? '' : value).trim();
    if (!raw) return null;
    let candidate = raw;
    if (/^\/\//.test(candidate)) {
      candidate = 'https:' + candidate;
    } else if (!/^https?:\/\//i.test(candidate)) {
      if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(candidate)) return null;
      candidate = 'https://' + candidate;
    }
    try {
      const u = new URL(candidate, location.href);
      return ['http:', 'https:'].includes(u.protocol) ? u.href : null;
    } catch (_) {
      return null;
    }
  }

  // 热搜一行：标题后面可直接跟网址，空格 / | / 全角｜ / Tab 都行；没写网址就拿标题去百度搜
  function splitHotLine(text) {
    const line = String(text || '').trim();
    const explicit = line.match(/^(.*?)\s*[|｜\t]\s*(.*)$/);
    if (explicit) return { title: explicit[1].trim() || '热搜', url: explicit[2].trim() };
    const tail = line.match(/^(.*\S)\s+(\S+)$/);
    if (tail && (safeUrl(tail[2]) || /^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(tail[2]))) {
      return { title: tail[1].trim(), url: tail[2].trim() };
    }
    return { title: line, url: '' };
  }

  function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  }

  function gridNumber(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 1 ? Math.round(n) : fallback;
  }

  function summarizeError(err) {
    const message = String((err && err.message) || err || '未知错误');
    return /failed to fetch|networkerror|network request failed|load failed/i.test(message) ? '网络不可达' : message;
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
      weather: { city: '北京', temp: '15°', condition: '晴', range: '15° ~ -1°' },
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
        { id: 'quote', type: 'quote', category: 'home', cols: 2, rows: 2 },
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
    if (!isPlainObject(raw)) return base;
    const out = { ...base, ...raw };
    out.engine = ENGINES.some(e => e.id === raw.engine) ? raw.engine : base.engine;
    out.wallpaper = { ...base.wallpaper, ...(isPlainObject(raw.wallpaper) ? raw.wallpaper : {}) };
    out.wallpaper.blur = Math.min(20, Math.max(0, Number(out.wallpaper.blur) || 0));
    out.wallpaper.dim = Math.min(.6, Math.max(0, Number(out.wallpaper.dim) || 0));
    out.anniversary = { ...base.anniversary, ...(isPlainObject(raw.anniversary) ? raw.anniversary : {}) };
    out.weather = { ...base.weather, ...(isPlainObject(raw.weather) ? raw.weather : {}) };

    // 分类：逐项过滤 null / 非对象，补全 id / name，并去重
    const cats = [];
    (Array.isArray(raw.categories) ? raw.categories.filter(isPlainObject) : []).forEach(c => {
      const id = String(c.id || '').trim() || uid();
      if (cats.some(x => x.id === id)) return;
      cats.push({ id, name: String(c.name || '').trim() || '未命名分类' });
    });
    if (!cats.length) base.categories.forEach(c => cats.push({ ...c }));
    if (!cats.some(c => c.id === 'home')) cats.unshift({ id: 'home', name: '主页' });
    out.categories = cats;

    // 热搜：逐项过滤并补全标题 / 网址
    if (Array.isArray(raw.hotSearch)) {
      out.hotSearch = raw.hotSearch.filter(isPlainObject).map(h => {
        const title = String(h.title || '').trim() || '热搜';
        const url = safeUrl(h.url) || 'https://www.baidu.com/s?wd=' + encodeURIComponent(title);
        return { title, url };
      });
    } else {
      out.hotSearch = base.hotSearch.map(h => ({ ...h }));
    }

    // 卡片：逐项过滤并补全 id / type / category / cols / rows，文件夹子项单独校验
    if (Array.isArray(raw.cards)) {
      // id 是 D1 主键，重复会让整包保存永远 409；导入的手写 JSON 里很常见，就地换新 id
      const usedIds = new Set();
      out.cards = raw.cards.filter(isPlainObject).map(c => {
        const type = String(c.type || 'link');
        let id = String(c.id || '').trim() || uid();
        if (usedIds.has(id)) id = uid();
        usedIds.add(id);
        let category = String(c.category || '').trim() || 'home';
        if (!cats.some(x => x.id === category)) category = 'home';
        const card = { id, type, category, cols: gridNumber(c.cols, 1), rows: gridNumber(c.rows, 1) };
        ['style', 'title', 'subtitle', 'cta', 'mark'].forEach(key => {
          if (c[key] != null) card[key] = String(c[key]);
        });
        // 文章正文：整段存进卡片，长度上限防止一条卡片把整包数据撑爆
        if (c.content != null) card.content = String(c.content).slice(0, 20000);
        if (c.color != null) card.color = safeColor(c.color);
        if (c.url != null) {
          const url = safeUrl(c.url);
          if (url) card.url = url;
        }
        if (type === 'folder') {
          card.title = card.title || '文件夹';
          card.items = (Array.isArray(c.items) ? c.items.filter(isPlainObject) : []).map(item => {
            const name = String(item.name || '').trim() || '应用';
            return {
              name,
              url: safeUrl(item.url) || '',
              mark: String(item.mark || name.slice(0, 1)),
              color: safeColor(item.color)
            };
          });
        }
        return card;
      });
    } else {
      out.cards = base.cards.map(c => ({ ...c }));
    }
    return out;
  }

  function loadData() {
    try {
      const raw = storageGet(DATA_KEY);
      return raw ? normalize(JSON.parse(raw)) : defaultData();
    } catch (_) {
      return defaultData();
    }
  }

  function loadUI() {
    // 编辑模式是临时状态，刷新后一律回到浏览模式
    try {
      const saved = JSON.parse(storageGet(UI_KEY) || '{}');
      return { editMode: false, activeCategory: String(saved.activeCategory || 'home') };
    } catch (_) {
      return { editMode: false, activeCategory: 'home' };
    }
  }

  // 旧版 workers.dev 地址在部分网络下 DNS 异常，升级到自定义 API 域名
  function normalizeApiBase(value) {
    const base = String(value || '').trim().replace(/\/+$/, '');
    return !base || base === LEGACY_API_BASE ? DEFAULT_API_BASE : base;
  }

  function loadApi() {
    const base = { baseUrl: DEFAULT_API_BASE, authed: false, lastError: '' };
    try {
      const saved = JSON.parse(storageGet(API_STORAGE_KEY) || '{}');
      // 登录态完全由服务端的 Cookie 决定，这里只记住 API 地址
      return { ...base, baseUrl: normalizeApiBase(saved.baseUrl) };
    } catch (_) {
      return base;
    }
  }

  function saveApi() {
    // 不把 authed / lastError 写入 localStorage：
    // 刷新页面后一律重新校验，避免「显示已登录但实际失效」的残留状态
    try {
      storageSet(API_STORAGE_KEY, JSON.stringify({ baseUrl: api.baseUrl }));
    } catch (_) { /* 存储被禁用时仅保留内存态 */ }
  }

  function setAuthed(next) {
    api.authed = next;
    if (!next) api.lastError = '';
    saveApi();
    updateApiStatus();
  }

  // 换服务地址即换凭据归属：旧地址的会话 Cookie 不属于新地址，登录态一律重来
  function setApiBase(next) {
    const value = String(next || '').trim();
    if (value === api.baseUrl) return;
    api.baseUrl = value;
    setAuthed(false);
  }

  function saveData(options) {
    const opts = options || {};
    storageSet(DATA_KEY, JSON.stringify(data));
    if (opts.markDirty !== false) markDirty(true);
    if (opts.skipApi || !api.baseUrl) return;
    if (!api.authed) {
      // 未登录时改动只落在本地：说一次，否则用户以为存上了
      if (!offlineNotified) {
        offlineNotified = true;
        toast('未登录，改动只保存在本地', { action: { label: '去登录', onClick: openSettings } });
      }
      updateSyncBadge();
      return;
    }
    scheduleApiSave();
  }

  function saveUI() {
    // 持久化时剔除 editMode，避免刷新后仍停留在编辑模式
    const { editMode, ...persisted } = ui;
    storageSet(UI_KEY, JSON.stringify(persisted));
  }

  async function apiFetch(path, options) {
    if (!api.baseUrl) throw new Error('未配置 Cloudflare API 地址');
    const opts = options || {};
    const headers = { ...(opts.headers || {}) };
    // 只有带 body 时才发 Content-Type：GET 保持简单请求，省掉一次 CORS 预检
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    // 凭据只存在 HttpOnly Cookie 里，脚本拿不到也不需要拿
    const response = await fetch(api.baseUrl.replace(/\/$/, '') + path, {
      method: opts.method || 'GET',
      headers,
      credentials: 'include',
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
    });
    // 登录接口的 401 只是密码错误，不能清掉当前已有效的 token
    if (response.status === 401 && path !== '/api/login') setAuthed(false);
    if (!response.ok) {
      let message = '';
      try { message = (await response.json()).error || ''; } catch (_) { /* ignore */ }
      const error = new Error('D1 API ' + response.status + (message ? '：' + message : ''));
      error.status = response.status;
      throw error;
    }
    return response.json();
  }

  async function loadFromApi(showToast) {
    // 拉取前取消待写队列，避免覆盖刚拉取的数据后又把旧数据 PUT 回去
    clearTimeout(apiTimer);
    apiTimer = null;
    if (!api.baseUrl) {
      api.lastError = '未配置 Cloudflare API 地址';
      updateApiStatus();
      return false;
    }
    if (dataDirty && !window.confirm('本地有尚未同步到 D1 的改动，继续拉取会用 D1 数据覆盖本地缓存。确定继续吗？')) {
      api.lastError = '已跳过拉取：本地有未同步改动';
      updateApiStatus();
      return false;
    }
    try {
      const state = await apiFetch('/api/state');
      data = normalize(state);
      storageSet(DATA_KEY, JSON.stringify(data));
      markDirty(false);
      api.lastError = '';
      offlineNotified = false;
      saveApi();
      renderAll();
      updateApiStatus();
      if (showToast) toast('已从 D1 加载数据');
      return true;
    } catch (err) {
      // 静默拉取也记录错误，但不弹 toast；未登录不是故障，不往状态栏里塞红字
      api.lastError = err.status === 401 ? '' : err.message;
      saveApi();
      updateApiStatus();
      if (showToast) toast(summarizeError(err), true);
      return false;
    }
  }

  async function saveToApi(auto) {
    if (!api.baseUrl || !api.authed) return false;
    clearTimeout(apiTimer);
    apiTimer = null;
    // 带上「我这份数据是从哪个版本改的」：别的标签页或设备已经写过，服务端会拒绝覆盖。
    // 拿不到版本（刚导入、刚恢复默认）时不带，那是明确的整包覆盖。
    const base = Number(data.updatedAt);
    const body = Number.isFinite(base) && base > 0 ? { ...data, baseUpdatedAt: base } : { ...data };
    try {
      const result = await apiFetch('/api/state', { method: 'PUT', body });
      if (result && Number.isFinite(Number(result.updatedAt))) {
        data.updatedAt = Number(result.updatedAt);
        storageSet(DATA_KEY, JSON.stringify(data));
      }
      api.lastError = '';
      offlineNotified = false;
      markDirty(false);
      saveApi();
      updateApiStatus();
      return true;
    } catch (err) {
      // 网络失败摘要进入状态栏；自动保存失败相同错误时不重复弹 toast
      const repeated = Boolean(auto && api.lastError === err.message);
      const conflict = err.status === 409;
      api.lastError = err.message;
      saveApi();
      updateApiStatus();
      // 覆盖被拒不是坏事：数据都还在，给一个能直接点的出口
      if (!repeated) {
        if (conflict) {
          toast(err.message, { action: { label: '立即拉取', onClick: () => { loadFromApi(true); } } });
        } else {
          toast(summarizeError(err), true);
        }
      }
      return false;
    }
  }

  function scheduleApiSave() {
    clearTimeout(apiTimer);
    apiTimer = setTimeout(() => { saveToApi(true); }, 800);
  }

  // 带「动作按钮」的提示：删除撤销、同步冲突、未登录都有出口
  function toast(message, options) {
    const opts = typeof options === 'boolean' ? { error: options } : (options || {});
    // 带动作的提示（未登录 / 冲突 / 删除撤销）不能被普通提示顶掉
    if (!opts.action && toastHasAction) return;
    toastHasAction = Boolean(opts.action);
    clearTimeout(toastTimer);
    const aboveMenu = el.contextMenu && !el.contextMenu.hidden;
    el.toast.className = 'toast show' + (opts.error ? ' error' : '') + (aboveMenu ? ' above-menu' : '');
    el.toast.textContent = '';
    const text = document.createElement('span');
    text.textContent = message;
    el.toast.appendChild(text);
    if (opts.action) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-action';
      btn.textContent = opts.action.label;
      btn.addEventListener('click', () => {
        hideToast();
        opts.action.onClick();
      });
      el.toast.appendChild(btn);
    }
    toastTimer = setTimeout(hideToast, opts.duration || (opts.action ? 6000 : 2800));
  }

  function hideToast() {
    clearTimeout(toastTimer);
    toastTimer = null;
    toastHasAction = false;
    el.toast.className = 'toast';
    el.toast.textContent = '';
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

  // 壁纸配色表：新增风格只加一行数据，样式由 CSS 变量消费
  const WALLPAPERS = {
    hill: ['radial-gradient(ellipse 70% 55% at 18% 12%, rgba(255,214,165,.95), transparent 70%)', 'radial-gradient(ellipse 90% 70% at 80% 100%, rgba(46,96,62,.95), transparent 72%)', '#8fb9c9 0%, #c6d6c2 38%, #3e6b48 100%'],
    aurora: ['radial-gradient(circle at 18% 18%, #5d8cff, transparent 42%)', 'radial-gradient(circle at 82% 30%, #ff8ab5, transparent 38%)', '#16244a, #3a2b62 52%, #0f3d43'],
    dusk: ['radial-gradient(circle at 70% 22%, #ffcf8a, transparent 35%)', '', '#3d2a52 0%, #8d4c63 46%, #d98564 100%']
  };

  function renderWallpaper() {
    const { style, blur, dim } = data.wallpaper;
    const [g1, g2, g3] = WALLPAPERS[style] || WALLPAPERS.hill;
    const root = document.documentElement.style;
    root.setProperty('--wallpaper-bg', [g1, g2, 'linear-gradient(165deg, ' + g3 + ')'].filter(Boolean).join(', '));
    root.setProperty('--wallpaper-blur', Number(blur || 0) + 'px');
    root.setProperty('--wallpaper-dim', Number(dim || 0));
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
    // 还在等 D1：分类也先空着，别先刷一版演示分类
    if (boardPending) {
      el.categoryNav.innerHTML = '';
      if (el.tabbar) el.tabbar.innerHTML = '';
      return;
    }
    // 分类可能在导入或删除后消失：回落到「主页」，否则桌面一片空白、手机下拉却显示另一个分类
    if (!data.categories.some(c => c.id === ui.activeCategory)) {
      ui.activeCategory = data.categories.some(c => c.id === 'home') ? 'home' : data.categories[0].id;
      saveUI();
    }
    el.categoryNav.innerHTML = data.categories.map(c =>
      '<button type="button" tabindex="0" data-category="' + esc(c.id) + '" class="' + (c.id === ui.activeCategory ? 'active' : '') +
      '" aria-label="切换到' + esc(c.name) + '" aria-pressed="' + (c.id === ui.activeCategory ? 'true' : 'false') + '">' + esc(c.name) + '</button>'
    ).join('');
    // 小屏把分类放到拇指够得着的底部标签栏，和桌面侧栏是同一份数据
    if (el.tabbar) {
      el.tabbar.innerHTML = data.categories.map(c =>
        '<button type="button" data-category="' + esc(c.id) + '" class="' + (c.id === ui.activeCategory ? 'active' : '') +
        '" aria-label="切换到' + esc(c.name) + '" aria-pressed="' + (c.id === ui.activeCategory ? 'true' : 'false') + '">' + esc(c.name) + '</button>'
      ).join('');
      // 分类多到要横向滚动时，把当前分类滚到中间
      const activeTab = el.tabbar.querySelector('.active');
      if (activeTab) activeTab.scrollIntoView({ block: 'nearest', inline: 'center' });
    }
  }

  function activateCategory(id) {
    if (!data.categories.some(c => c.id === id)) return;
    ui.activeCategory = id;
    saveUI();
    renderCategories();
    renderBoard();
  }

  // 返回今天减去目标日期的天数；负数表示日期在未来
  function dayDiff(dateStr) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '');
    if (!match) return 0;
    const then = Date.UTC(+match[1], +match[2] - 1, +match[3]);
    const now = new Date();
    const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.floor((today - then) / 86400000);
  }

  function cardOps(card) {
    if (!ui.editMode) return '';
    return '<div class="card-ops">' +
      '<button type="button" data-op="edit" title="编辑">✎</button>' +
      '<button type="button" data-op="delete" title="删除">×</button>' +
      '</div>';
  }

  // 每张卡片右上角的「⋯」：右键不容易被发现，点这里能打开同一份菜单
  function cardMoreButton() {
    return '<button type="button" class="card-more" data-more aria-label="更多操作" title="更多操作">⋯</button>';
  }

  function cardInner(card) {
    switch (card.type) {
      case 'anniversary': {
        const info = data.anniversary;
        const parts = String(info.date || '').split('-');
        const dateText = parts.length === 3 ? parts[0] + '年' + Number(parts[1]) + '月' + Number(parts[2]) + '日' : info.date;
        const diff = dayDiff(info.date);
        const count = Math.abs(diff).toLocaleString('zh-CN');
        const unit = diff < 0 ? '天后' : '天';
        const label = diff < 0 ? '距离纪念日还有' + count + '天' : '已累计' + count + '天';
        return '<div class="anniversary-inner">' +
          '<h2>' + esc(info.title) + '</h2>' +
          '<div><div class="anniversary-count" aria-label="' + esc(label) + '"><strong>' + count + '</strong><span>' + unit + '</span></div>' +
          '<div class="anniversary-date">' + esc(dateText) + '</div></div>' +
          '</div>' +
          '<div class="anniversary-clock"><div class="clock-time" data-clock>--:--</div></div>';
      }
      case 'promo':
        return '<h3>' + esc(card.title) + '</h3><p>' + esc(card.subtitle) + '</p><span class="promo-cta">' + esc(card.cta || 'Start') + '</span>';
      case 'hot':
        return '<div class="w-body" data-widget="hot">' + hotInner() + '</div>';
      case 'folder':
        return '<div class="folder-head"><strong>' + esc(card.title || '文件夹') + '</strong><span>' + (card.items || []).length + ' 个应用</span></div>' +
          '<div class="folder-grid">' + (card.items || []).map((item, index) =>
            '<div class="folder-app" tabindex="0" role="button" aria-label="打开应用：' + esc(item.name) + '" data-app-url="' + esc(item.url || '') + '" data-app-index="' + index + '"><i style="background:' + safeColor(item.color) + '">' + esc(item.mark) + '</i><span>' + esc(item.name) + '</span></div>'
          ).join('') + '</div>';
      case 'mini':
        return '<h3>' + esc(card.title) + '</h3><p>' + esc(card.subtitle) + '</p><span class="mini-tag">' + esc(card.title) + '</span>';
      case 'calendar': {
        const now = new Date();
        const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
        return '<div class="calendar-top"><strong>' + now.getDate() + '</strong><span>' + weekdays[now.getDay()] + '</span></div>' +
          '<div class="calendar-meta">' + now.getFullYear() + '年' + (now.getMonth() + 1) + '月</div>';
      }
      case 'weather':
        return '<div class="w-body" data-widget="weather">' + weatherInner() + '</div>';
      case 'quote':
        return '<div class="w-body" data-widget="quote">' + quoteInner() + '</div>';
      case 'article':
        return '<div class="article-inner"><span class="article-tag">文章</span>' +
          '<div class="article-line">' + esc(articleTitle(card)) + '</div></div>';
      case 'mindmap':
      case 'pdf':
        return '<h3>' + esc(card.title) + '</h3><p>' + esc(card.subtitle) + '</p>';
      case 'link':
      default:
        return '<div class="link-icon" style="--icon-color:' + safeColor(card.color) + '">' + esc(card.mark || (card.title || '?').slice(0, 1)) + '</div>' +
          '<div class="link-label">' + esc(card.title) + '</div>';
    }
  }

  function cardLabel(card) {
    const names = { anniversary: '纪念日', hot: '百度热搜', folder: '应用文件夹', calendar: '日历', weather: '天气', quote: '一言', article: '文章' };
    const name = card.type === 'article' ? articleTitle(card) : (card.title || names[card.type] || '网址');
    if (ui.editMode) return '编辑模式：' + name;
    const actionable = card.url || card.type === 'hot' || card.type === 'folder' || card.type === 'article';
    return name + (actionable ? '，按回车打开' : '');
  }

  // 文章卡片在网格里只占一行：优先用标题，没有标题就取正文第一行
  function articleTitle(card) {
    const title = String(card.title || '').trim();
    if (title) return title;
    const first = String(card.content || '').split('\n').map(s => s.trim()).filter(Boolean)[0]
      .replace(/^#{1,6}\s+/, '').replace(/^[>\-*+]\s+/, '').replace(/[*_`~]/g, '');
    return first || '未命名文章';
  }

  // 等 D1 时占位：用同样的网格排几块半透明块，比「空板」和「假数据」都诚实
  function boardSkeleton() {
    return [
      '<div class="card card--skeleton" style="--cols:4;--rows:2"></div>',
      '<div class="card card--skeleton" style="--cols:2;--rows:2"></div>',
      '<div class="card card--skeleton" style="--cols:2;--rows:2"></div>',
      '<div class="card card--skeleton" style="--cols:2;--rows:1"></div>',
      '<div class="card card--skeleton" style="--cols:2;--rows:1"></div>',
      '<div class="card card--skeleton" style="--cols:1;--rows:1"></div>',
      '<div class="card card--skeleton" style="--cols:1;--rows:1"></div>',
      '<div class="card card--skeleton" style="--cols:1;--rows:1"></div>',
      '<div class="card card--skeleton" style="--cols:1;--rows:1"></div>'
    ].join('');
  }

  function renderBoard() {
    document.body.classList.toggle('edit-mode', ui.editMode);
    el.editToggle.classList.toggle('active', ui.editMode);
    if (el.mobileEdit) {
      el.mobileEdit.classList.toggle('active', ui.editMode);
      el.mobileEdit.setAttribute('aria-pressed', ui.editMode ? 'true' : 'false');
      el.mobileEdit.textContent = ui.editMode ? '完成' : '编辑';
    }
    if (boardPending) {
      el.board.innerHTML = boardSkeleton();
      updateClock();
      return;
    }
    const cards = data.cards.filter(c => c.category === ui.activeCategory);
    if (!cards.length) {
      // 空分类不是「加载失败」：说清楚，并直接给一个添加入口
      const name = (data.categories.find(c => c.id === ui.activeCategory) || {}).name || '这个分类';
      el.board.innerHTML = '<div class="board-empty"><p>' +
        (data.cards.length ? '「' + esc(name) + '」还没有卡片' : '这里还是空的') +
        '</p><button type="button" class="btn btn-primary" data-empty-add>添加卡片</button></div>';
      updateClock();
      return;
    }
    el.board.innerHTML = cards.map(card => {
      const classes = ['card', 'card--' + card.type, card.style || ''].filter(Boolean).join(' ');
      return '<div class="' + esc(classes) + '" data-id="' + esc(card.id) + '" data-cols="' + Number(card.cols || 1) + '" data-rows="' + Number(card.rows || 1) + '"' +
        ' tabindex="0" role="button" aria-label="' + esc(cardLabel(card)) + '"' +
        ' style="--cols:' + Number(card.cols || 1) + ';--rows:' + Number(card.rows || 1) + '"' +
        (ui.editMode ? ' draggable="true"' : '') + '>' +
        cardOps(card) + cardMoreButton() + cardInner(card) + '</div>';
    }).join('') + '<button type="button" class="card card--add" data-add-card aria-label="添加卡片"><span aria-hidden="true">＋</span></button>';
    scheduleWidgetRefresh();
    updateClock();
  }

  function renderAll() {
    renderWallpaper();
    renderEngine();
    renderCategories();
    renderBoard();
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

  function updateApiStatus() {
    const node = document.getElementById('apiStatus');
    if (node) {
      // 网络错误不再被过滤，给出可读摘要
      const error = api.lastError ? summarizeError(api.lastError) : '';
      node.textContent = 'API：' + (api.baseUrl || '未配置') + ' · 状态：' + (api.authed ? '已登录' : '未登录') +
        (error ? '\n最近错误：' + error : '');
      node.className = 'status' + (error ? ' error' : (api.authed ? ' ok' : ''));
    }
    updateSyncBadge();
  }

  // 页面右上角常驻角标：不用点开设置就知道「这是不是我的数据、存上了没有」
  function syncState() {
    if (!api.authed) return storageGet(DATA_KEY) ? 'signed-out' : 'demo';
    return api.lastError ? 'error' : 'ok';
  }

  function updateSyncBadge() {
    const badge = el.syncBadge;
    if (!badge) return;
    const state = syncState();
    const labels = { ok: '已同步', 'signed-out': '未登录', demo: '演示数据', error: '同步失败' };
    const titles = {
      ok: '数据已同步到 D1，点击打开设置',
      'signed-out': '未登录：显示的是本地缓存，点击登录',
      demo: '未登录：显示的是演示数据，点击登录',
      error: '同步失败：' + summarizeError(api.lastError || '') + '，点击重试'
    };
    badge.textContent = labels[state];
    badge.className = 'sync-badge ' + state;
    badge.title = titles[state];
    badge.setAttribute('aria-label', titles[state]);
  }

  function setFieldError(form, name, message) {
    const node = form.querySelector('[data-error="' + name + '"]');
    if (node) {
      node.textContent = message || '';
      node.hidden = !message;
    }
    if (message && form.elements[name] && form.elements[name].focus) form.elements[name].focus();
  }

  // 登录 / 拉取成功后把表单同步为最新 data，避免随后保存把旧值写回 D1
  function fillSettingsForm(form) {
    if (!form) return;
    const set = (name, value) => { if (form.elements[name]) form.elements[name].value = value; };
    set('engine', data.engine);
    set('wallpaperStyle', data.wallpaper.style);
    set('blur', data.wallpaper.blur);
    set('dim', data.wallpaper.dim);
    set('annivTitle', data.anniversary.title);
    set('annivDate', data.anniversary.date);
    set('city', data.weather.city);
    set('weatherTemp', data.weather.temp);
    set('weatherCondition', data.weather.condition);
    set('weatherRange', data.weather.range);
    set('hot', data.hotSearch.map(h => h.title + (h.url ? '|' + h.url : '')).join('\n'));
    set('apiBase', api.baseUrl);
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
    // 用空格分开：手机上不用再切键盘找 |
    const hotText = data.hotSearch.map(h => h.title + (h.url ? ' ' + h.url : '')).join('\n');

    const d1Section =
      '<div class="section"><h3>Cloudflare D1</h3><div class="grid2">' +
      '<div class="field full"><label>Worker API 地址</label><input name="apiBase" value="' + esc(api.baseUrl) + '" placeholder="' + DEFAULT_API_BASE + '">' +
      '<span class="field-error" data-error="apiBase" hidden></span></div>' +
      '<div class="field full"><label>管理员密码（仅登录时使用，不保存）</label>' +
      '<div class="input-row"><input name="adminPassword" type="password" placeholder="输入后点击登录 D1" autocomplete="off">' +
      '<button type="button" class="btn" data-toggle-password>显示</button></div>' +
      '<p class="hint">登录后 30 天内不用再输密码。</p></div>' +
      '</div>' +
      '<div id="apiStatus" class="status"></div>' +
      '<div class="actions">' +
      '<button type="button" class="btn btn-primary" data-api="login">' + (api.authed ? '重新登录' : '登录 D1') + '</button>' +
      '<button type="button" class="btn" data-api="pull">从 D1 拉取</button>' +
      '<button type="button" class="btn" data-api="push">保存到 D1</button>' +
      '<button type="button" class="btn" data-api="logout">退出登录</button>' +
      '</div>' +
      '<p class="hint">登录凭据存在浏览器的 HttpOnly Cookie 里（30 天），密码不会写入浏览器；登录后本地改动会自动保存到 D1。</p>' +
      '</div>';

    const generalSection =
      '<div class="section"><h3>常规</h3><div class="grid2">' +
      '<div class="field"><label>搜索引擎</label><select name="engine">' + engines + '</select></div>' +
      '<div class="field"><label>壁纸风格</label><select name="wallpaperStyle">' + styles + '</select></div>' +
      '<div class="field"><label>壁纸模糊（px）</label><input name="blur" type="number" min="0" max="20" value="' + Number(data.wallpaper.blur || 0) + '"></div>' +
      '<div class="field"><label>遮罩深浅（0 - 0.6）</label><input name="dim" type="number" min="0" max="0.6" step="0.05" value="' + Number(data.wallpaper.dim || 0) + '"></div>' +
      '</div></div>';

    const contentSection =
      '<div class="section"><h3>组件内容</h3><div class="grid2">' +
      '<div class="field"><label>纪念日标题</label><input name="annivTitle" value="' + esc(data.anniversary.title) + '"></div>' +
      '<div class="field"><label>纪念日日期（YYYY-MM-DD）</label><input name="annivDate" value="' + esc(data.anniversary.date) + '"></div>' +
      '<div class="field"><label>天气城市（填城市名，打开页面自动获取实时天气）</label><input name="city" value="' + esc(data.weather.city) + '" placeholder="北京"></div>' +
      '<div class="field"><label>温度（获取失败时的兜底）</label><input name="weatherTemp" value="' + esc(data.weather.temp) + '" placeholder="15°"></div>' +
      '<div class="field"><label>天气状况（兜底）</label><input name="weatherCondition" value="' + esc(data.weather.condition) + '" placeholder="晴"></div>' +
      '<div class="field"><label>温度范围（兜底）</label><input name="weatherRange" value="' + esc(data.weather.range) + '" placeholder="15° ~ -1°"></div>' +
      '<div class="field full"><label>热搜兜底列表（打开页面会自动获取实时榜单；获取失败时显示这里，每行一条，标题后可跟网址）</label>' +
      '<textarea name="hot">' + esc(hotText) + '</textarea>' +
      '<span class="field-error" data-error="hot" hidden></span></div>' +
      '</div></div>';

    const backupSection =
      '<div class="section"><h3>数据备份</h3>' +
      '<div class="actions">' +
      '<button type="button" class="btn" data-action="export">导出 JSON</button>' +
      '<button type="button" class="btn" data-action="import">导入 JSON（仅本地）</button>' +
      '<button type="button" class="btn" data-action="import-push">导入并覆盖 D1</button>' +
      '<button type="button" class="btn btn-danger" data-action="reset">恢复默认（仅本地）</button>' +
      '<button type="button" class="btn btn-danger" data-action="reset-push">恢复默认并覆盖 D1</button>' +
      '</div>' +
      '<p class="hint">导入 / 恢复默认默认只修改本地缓存，不会写入 D1；需要覆盖 D1 时请使用对应的覆盖按钮并二次确认。</p>' +
      '</div>';

    // 没登录时把 D1 提到最前：那正是打开设置最想做的事
    const order = api.authed
      ? [generalSection, contentSection, d1Section, backupSection]
      : [d1Section, generalSection, contentSection, backupSection];

    showModal(
      '<div class="modal-head"><div><h2>设置与数据同步</h2><p class="sub">主数据存放在 Cloudflare D1，本地浏览器仅保留缓存。</p></div>' +
      '<button class="close-x" type="button" data-close aria-label="关闭">×</button></div>' +
      '<form id="settingsForm">' +
      order.join('') +
      '<div class="actions"><button type="submit" class="btn btn-primary">保存设置</button>' +
      '<button type="button" class="btn" data-close>取消</button></div>' +
      '</form>'
    );

    updateApiStatus();
    const form = document.getElementById('settingsForm');
    const pwdToggle = form.querySelector('[data-toggle-password]');
    if (pwdToggle) {
      pwdToggle.addEventListener('click', () => {
        const input = form.elements.adminPassword;
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        pwdToggle.textContent = show ? '隐藏' : '显示';
      });
    }
    fillSettingsForm(form);

    form.addEventListener('submit', event => {
      event.preventDefault();
      const fd = new FormData(form);
      const baseRaw = String(fd.get('apiBase') || '').trim();
      const baseUrl = baseRaw ? safeUrl(baseRaw) : '';
      if (baseRaw && !baseUrl) {
        setFieldError(form, 'apiBase', 'API 地址无效，请输入 http(s) 网址或域名');
        return;
      }
      setFieldError(form, 'apiBase', '');

      const hotLines = [];
      let badLine = 0;
      String(fd.get('hot') || '').split('\n').forEach((line, index) => {
        if (!line.trim()) return;
        const parsed = splitHotLine(line);
        const url = parsed.url ? safeUrl(parsed.url) : 'https://www.baidu.com/s?wd=' + encodeURIComponent(parsed.title);
        if (!url) badLine = index + 1;
        hotLines.push({ title: parsed.title, url: url || '' });
      });
      if (badLine) {
        setFieldError(form, 'hot', '第 ' + badLine + ' 行网址无效，请填写完整网址（如 https://example.com 或 example.com）');
        return;
      }
      setFieldError(form, 'hot', '');

      data.engine = String(fd.get('engine') || 'baidu');
      data.wallpaper.style = String(fd.get('wallpaperStyle') || 'hill');
      data.wallpaper.blur = Math.min(20, Math.max(0, Number(fd.get('blur')) || 0));
      data.wallpaper.dim = Math.min(.6, Math.max(0, Number(fd.get('dim')) || 0));
      data.anniversary.title = String(fd.get('annivTitle') || '纪念日');
      data.anniversary.date = String(fd.get('annivDate') || '2020-05-20');
      data.weather = {
        city: String(fd.get('city') || '').trim(),
        temp: String(fd.get('weatherTemp') || '').trim() || '15°',
        condition: String(fd.get('weatherCondition') || '').trim() || '晴',
        range: String(fd.get('weatherRange') || '').trim()
      };
      data.hotSearch = hotLines;
      setApiBase((baseUrl || '').replace(/\/$/, ''));
      saveData();
      renderAll();
      closeModal();
      toast('设置已保存');
    });

    form.querySelectorAll('[data-api]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const fd = new FormData(form);
        const baseRaw = String(fd.get('apiBase') || '').trim();
        if (baseRaw) {
          const parsedBase = safeUrl(baseRaw);
          if (!parsedBase) {
            setFieldError(form, 'apiBase', 'API 地址无效，请输入 http(s) 网址或域名');
            return;
          }
          setApiBase(parsedBase.replace(/\/$/, ''));
        }
        const password = String(fd.get('adminPassword') || '');
        btn.disabled = true;
        try {
          if (btn.dataset.api === 'login') {
            if (!api.baseUrl) throw new Error('请先填写 Worker API 地址');
            if (!password) throw new Error('请输入管理员密码');
            // 登录成功时服务端下发 HttpOnly Cookie，脚本拿不到也不需要保存任何凭据
            await apiFetch('/api/login', { method: 'POST', body: { password } });
            form.elements.adminPassword.value = '';
            const loaded = await loadFromApi(false);
            if (!loaded) {
              api.authed = false;
              updateApiStatus();
              toast(/跳过/.test(api.lastError || '') ? '已登录，但保留了本地数据（未拉取 D1）' : '已登录，但无法读取 D1 数据，请稍后重试', true);
              return;
            }
            api.authed = true;
            api.lastError = '';
            saveApi();
            updateApiStatus();
            fillSettingsForm(form);
            toast('已登录 D1');
          } else if (btn.dataset.api === 'logout') {
            clearTimeout(apiTimer);
            apiTimer = null;
            try {
              await apiFetch('/api/logout', { method: 'POST' });
            } finally {
              setAuthed(false);
            }
            toast('已退出 D1');
          } else if (btn.dataset.api === 'pull') {
            const loaded = await loadFromApi(true);
            if (loaded) {
              api.authed = true;
              saveApi();
              updateApiStatus();
              fillSettingsForm(form);
            }
          } else if (btn.dataset.api === 'push') {
            if (!api.authed) throw new Error('请先登录 D1');
            const ok = await saveToApi(false);
            if (ok) toast('已保存到 D1');
          }
        } catch (err) {
          api.lastError = err.message;
          updateApiStatus();
          toast(summarizeError(err), true);
        } finally {
          btn.disabled = false;
        }
      });
    });

    form.querySelector('[data-action="export"]').addEventListener('click', exportData);
    form.querySelector('[data-action="import"]').addEventListener('click', () => {
      pendingImportPush = false;
      el.importFile.click();
    });
    form.querySelector('[data-action="import-push"]').addEventListener('click', () => {
      if (!api.authed) { toast('请先登录 D1', true); return; }
      pendingImportPush = true;
      el.importFile.click();
    });
    form.querySelector('[data-action="reset"]').addEventListener('click', () => {
      if (!window.confirm('恢复默认只会重置本浏览器的本地缓存，不会覆盖 D1。确定继续吗？')) return;
      clearTimeout(apiTimer);
      apiTimer = null;
      data = defaultData();
      saveData({ skipApi: true });
      renderAll();
      closeModal();
      toast('已恢复默认数据（仅本地，未同步 D1）');
    });
    form.querySelector('[data-action="reset-push"]').addEventListener('click', async () => {
      if (!api.authed) { toast('请先登录 D1', true); return; }
      if (!window.confirm('这会先重置本地缓存，然后立即用默认数据覆盖 D1 中的全部数据，确定继续吗？')) return;
      clearTimeout(apiTimer);
      apiTimer = null;
      data = defaultData();
      saveData({ skipApi: true });
      renderAll();
      const ok = await saveToApi(false);
      if (ok) toast('已恢复默认并覆盖 D1');
      closeModal();
    });
  }

  function openCardDialog(id) {
    const card = id ? data.cards.find(c => c.id === id) : null;
    const value = key => esc(card && card[key] != null ? card[key] : '');
    const itemsText = card && Array.isArray(card.items) ? JSON.stringify(card.items, null, 2) : '[]';
    const options = [['link', '普通网址'], ['article', '文章卡片（单行标题，点击阅读）'], ['promo', '推广大卡片'], ['mini', '横向小卡片'], ['folder', '应用文件夹'], ['hot', '百度热搜（实时）'], ['anniversary', '纪念日'], ['calendar', '日历'], ['weather', '天气（实时）'], ['quote', '一言（实时）'], ['mindmap', '思维导图'], ['pdf', 'PDF 工具箱']]
      .map(([v, name]) => '<option value="' + v + '"' + (card && card.type === v ? ' selected' : '') + '>' + name + '</option>').join('');
    const categoryOptions = data.categories.map(c => '<option value="' + esc(c.id) + '"' + ((card ? card.category : ui.activeCategory) === c.id ? ' selected' : '') + '>' + esc(c.name) + '</option>').join('');

    showModal(
      '<div class="modal-head"><div><h2>' + (card ? '编辑卡片' : '添加卡片') + '</h2><p class="sub">数据保存在 Cloudflare D1，本地仅保留缓存。</p></div>' +
      '<button class="close-x" type="button" data-close aria-label="关闭">×</button></div>' +
      '<form id="cardForm"><div class="grid2">' +
      '<div class="field"><label>类型</label><select name="type">' + options + '</select></div>' +
      '<div class="field"><label>所属分类</label><select name="category">' + categoryOptions + '</select></div>' +
      '<div class="field"><label>标题</label><input name="title" value="' + value('title') + '" placeholder="例如：GitHub"></div>' +
      '<div class="field"><label>描述 / 副标题</label><input name="subtitle" value="' + value('subtitle') + '"></div>' +
      '<div class="field full"><label>网址</label><input name="url" value="' + value('url') + '" placeholder="https://...">' +
      '<span class="field-error" data-error="url" hidden></span></div>' +
      '<div class="field"><label>图标文字</label><input name="mark" value="' + value('mark') + '" placeholder="GH"></div>' +
      '<div class="field"><label>图标颜色（#RGB 或 #RRGGBB）</label><input name="color" value="' + value('color') + '" placeholder="#5b7cfa">' +
      '<span class="field-error" data-error="color" hidden></span></div>' +
      '<div class="field"><label>宽度（1 / 2 / 4 格）</label><select name="cols">' + [1, 2, 4].map(n => '<option value="' + n + '"' + ((card ? card.cols : 1) === n ? ' selected' : '') + '>' + n + '</option>').join('') + '</select></div>' +
      '<div class="field"><label>高度（1 / 2 格）</label><select name="rows">' + [1, 2].map(n => '<option value="' + n + '"' + ((card ? card.rows : 1) === n ? ' selected' : '') + '>' + n + '</option>').join('') + '</select></div>' +
      '<div class="field full" data-folder-field><label>文件夹子项（JSON 数组）</label>' +
      '<textarea name="items">' + esc(itemsText) + '</textarea>' +
      '<span class="field-error" data-error="items" hidden></span>' +
      '<p class="hint">格式：[{"name":"名称","url":"https://...","mark":"字","color":"#5b7cfa"}]；name 与 url 必填。</p></div>' +
      '<div class="field full" data-article-field><label>文章正文（支持 Markdown，网格里只显示标题一行）</label>' +
      '<textarea name="content" rows="8" placeholder="# 标题&#10;&#10;| 列一 | 列二 |&#10;| --- | ---: |&#10;| A | B |">' + esc(card && card.content ? card.content : '') + '</textarea>' +
      '<span class="field-error" data-error="content" hidden></span>' +
      '<p class="hint">支持标题、粗斜体、代码块、链接、图片、列表、引用、分隔线、表格（| 列 | 列 | + | --- | --- |）；标题留空时自动取正文第一行。</p></div>' +
      '</div><div class="actions"><button type="submit" class="btn btn-primary">保存卡片</button><button type="button" class="btn" data-close>取消</button></div></form>'
    );

    const form = document.getElementById('cardForm');
    const folderField = form.querySelector('[data-folder-field]');
    const articleField = form.querySelector('[data-article-field]');
    const toggleTypeFields = () => {
      const type = form.elements.type.value;
      if (folderField) folderField.hidden = type !== 'folder';
      if (articleField) articleField.hidden = type !== 'article';
    };
    form.elements.type.addEventListener('change', toggleTypeFields);
    toggleTypeFields();

    form.addEventListener('submit', event => {
      event.preventDefault();
      const fd = new FormData(form);
      const type = String(fd.get('type'));
      const rawUrl = String(fd.get('url') || '').trim();
      const url = rawUrl ? safeUrl(rawUrl) : '';
      if (rawUrl && !url) {
        setFieldError(form, 'url', '网址无效，请输入 https://example.com 或 example.com');
        return;
      }
      setFieldError(form, 'url', '');
      const rawColor = String(fd.get('color') || '').trim();
      if (rawColor && !HEX_COLOR.test(rawColor)) {
        setFieldError(form, 'color', '颜色需为 #RGB 或 #RRGGBB');
        return;
      }
      setFieldError(form, 'color', '');

      const updates = {
        type,
        category: String(fd.get('category')),
        title: String(fd.get('title') || '').trim(),
        subtitle: String(fd.get('subtitle') || '').trim(),
        url: url || '',
        mark: String(fd.get('mark') || '').trim(),
        color: safeColor(rawColor),
        cols: gridNumber(fd.get('cols'), 1),
        rows: gridNumber(fd.get('rows'), 1)
      };
      if (type === 'folder') {
        const rawItems = String(fd.get('items') || '').trim() || '[]';
        let parsed;
        try { parsed = JSON.parse(rawItems); } catch (_) { parsed = null; }
        if (!Array.isArray(parsed)) {
          setFieldError(form, 'items', '子项必须是 JSON 数组');
          return;
        }
        const items = [];
        for (let i = 0; i < parsed.length; i += 1) {
          const item = parsed[i];
          const itemUrl = isPlainObject(item) ? safeUrl(item.url) : null;
          if (!isPlainObject(item) || !String(item.name || '').trim() || !itemUrl) {
            setFieldError(form, 'items', '第 ' + (i + 1) + ' 项缺少 name 或 url 无效');
            return;
          }
          const name = String(item.name).trim();
          items.push({
            name,
            url: itemUrl,
            mark: String(item.mark || name.slice(0, 1)),
            color: safeColor(item.color)
          });
        }
        updates.title = updates.title || '文件夹';
        updates.items = items;
        setFieldError(form, 'items', '');
      }
      if (type === 'article') {
        const content = String(fd.get('content') || '').trim();
        if (!content) {
          setFieldError(form, 'content', '请填写文章正文');
          return;
        }
        setFieldError(form, 'content', '');
        updates.content = content;
      }
      if (card) {
        if (type !== 'folder') delete card.items;
        if (type !== 'article') delete card.content;
        Object.assign(card, updates);
      } else {
        data.cards.push({ id: uid(), ...updates });
      }
      saveData();
      ui.activeCategory = updates.category;
      saveUI();
      renderCategories();
      renderBoard();
      closeModal();
      toast(card ? '卡片已更新' : '卡片已添加');
    });
  }

  // 文件夹里的单个应用：名字 / 网址 / 图标 / 颜色
  function openLinkDialog(cardId, index) {
    const card = findCard(cardId);
    const item = card && Array.isArray(card.items) ? card.items[index] : null;
    if (!item) return;
    showModal(
      '<div class="modal-head"><div><h2>编辑链接</h2><p class="sub">只改文件夹里的这一个应用。</p></div>' +
      '<button class="close-x" type="button" data-close aria-label="关闭">×</button></div>' +
      '<form id="linkForm"><div class="grid2">' +
      '<div class="field"><label>名称</label><input name="name" value="' + esc(item.name) + '">' +
      '<span class="field-error" data-error="name" hidden></span></div>' +
      '<div class="field"><label>图标文字</label><input name="mark" value="' + esc(item.mark) + '" placeholder="留空取名称首字"></div>' +
      '<div class="field full"><label>网址</label><input name="url" value="' + esc(item.url) + '" placeholder="https://...">' +
      '<span class="field-error" data-error="url" hidden></span></div>' +
      '<div class="field"><label>颜色（#RGB 或 #RRGGBB）</label><input name="color" value="' + esc(item.color) + '" placeholder="#5b7cfa">' +
      '<span class="field-error" data-error="color" hidden></span></div>' +
      '</div><div class="actions"><button type="submit" class="btn btn-primary">保存</button>' +
      '<button type="button" class="btn" data-close>取消</button></div></form>'
    );

    const form = document.getElementById('linkForm');
    form.addEventListener('submit', event => {
      event.preventDefault();
      const fd = new FormData(form);
      const name = String(fd.get('name') || '').trim();
      if (!name) {
        setFieldError(form, 'name', '请填写名称');
        return;
      }
      const url = safeUrl(fd.get('url'));
      if (!url) {
        setFieldError(form, 'url', '网址无效，请输入 https://example.com 或 example.com');
        return;
      }
      const rawColor = String(fd.get('color') || '').trim();
      if (rawColor && !HEX_COLOR.test(rawColor)) {
        setFieldError(form, 'color', '颜色需为 #RGB 或 #RRGGBB');
        return;
      }
      card.items[index] = {
        name,
        url,
        mark: String(fd.get('mark') || '').trim() || name.slice(0, 1),
        color: safeColor(rawColor)
      };
      saveData();
      renderBoard();
      closeModal();
      toast('链接已更新');
    });
  }

  function openCard(url) {
    const target = safeUrl(url);
    if (!target) return;
    window.open(target, '_blank', 'noopener,noreferrer');
  }

  // 文章卡片：网格里只露一行，点开是完整的阅读视图
  // 轻量 Markdown：先把整篇转义成纯文本，再生成标签。
  // 支持标题、粗斜体、行内代码、代码块、链接、图片、列表、引用、分隔线、换行。
  function renderMarkdown(source) {
    const lines = String(source || '').replace(/\r\n?/g, '\n').split('\n');
    const blocks = [];
    let paragraph = [];
    let listType = '';
    let listItems = [];
    let inCode = false;
    let codeLines = [];

    const inline = text => {
      const code = [];
      // 行内代码先抽出来占位，避免里面的 * _ [ 被后面的规则误伤
      let out = text.replace(/`([^`\n]+)`/g, (_, body) => {
        code.push('<code>' + body + '</code>');
        return '\u0000' + (code.length - 1) + '\u0000';
      });
      out = out
        .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, url) => {
          const safe = safeUrl(url);
          return safe ? '<img src="' + esc(safe) + '" alt="' + alt + '" loading="lazy">' : alt;
        })
        .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
          const safe = safeUrl(url);
          return safe
            ? '<a href="' + esc(safe) + '" target="_blank" rel="noopener noreferrer">' + label + '</a>'
            : label;
        })
        .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
        .replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
        .replace(/(^|[^_])_([^_\n]+)_/g, '$1<em>$2</em>')
        .replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
      return out.replace(/\u0000(\d+)\u0000/g, (_, i) => code[Number(i)]);
    };

    const flushParagraph = () => {
      if (!paragraph.length) return;
      blocks.push('<p>' + inline(paragraph.join(' ')).replace(/\n/g, '<br>') + '</p>');
      paragraph = [];
    };
    let listContinued = false;
    // 列表项之间隔了正文：把正文并进上一项，保证同一个 ol 连续编号
    const flushList = () => {
      if (!listItems.length) return;
      const tag = listType === 'ol' ? 'ol' : 'ul';
      const cls = listContinued ? ' class="reader-continued"' : '';
      blocks.push('<' + tag + cls + '>' + listItems.map(item => '<li>' + inline(item) + '</li>').join('') + '</' + tag + '>');
      listItems = [];
      listType = '';
      listContinued = false;
    };
    const flushAll = () => { flushParagraph(); flushList(); };

    const splitCells = row => row.trim().replace(/^\||\|$/g, '').split('|').map(s => s.trim());
    const isTableDivider = row => {
      const cells = splitCells(row);
      return cells.length > 0 && cells.every(cell => /^:?-{1,}:?$/.test(cell));
    };

    // 表格只在「表头行 + 分隔行 + 至少一行数据」时成立，避免把普通带竖线的句子误判
    const tableAt = i => {
      if (!lines[i].includes('|') || i + 1 >= lines.length || !isTableDivider(lines[i + 1])) return -1;
      const count = splitCells(lines[i]).length;
      if (splitCells(lines[i + 1]).length !== count) return -1;
      let end = i + 2;
      while (end < lines.length && lines[end].trim() && lines[end].includes('|')) end += 1;
      return end > i + 2 ? end : -1;
    };

    const renderTable = (start, end) => {
      const head = splitCells(lines[start]);
      const aligns = splitCells(lines[start + 1]).map(cell =>
        cell.startsWith(':') && cell.endsWith(':') ? 'center' : cell.endsWith(':') ? 'right' : cell.startsWith(':') ? 'left' : ''
      );
      const style = aligns.map(a => a ? ' style="text-align:' + a + '"' : '');
      const body = lines.slice(start + 2, end).map(row => {
        const cells = splitCells(row);
        return '<tr>' + head.map((_, i) => '<td' + (style[i] || '') + '>' + inline(esc(cells[i] || '')) + '</td>').join('') + '</tr>';
      }).join('');
      blocks.push('<div class="reader-table-wrap"><table><thead><tr>' +
        head.map((cell, i) => '<th' + (style[i] || '') + '>' + inline(esc(cell)) + '</th>').join('') +
        '</tr></thead><tbody>' + body + '</tbody></table></div>');
      return end;
    };

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*```/.test(line)) {
        if (inCode) {
          blocks.push('<pre><code>' + codeLines.join('\n') + '</code></pre>');
          codeLines = [];
          inCode = false;
        } else {
          flushAll();
          inCode = true;
        }
        continue;
      }
      if (inCode) { codeLines.push(esc(line)); continue; }

      const tableEnd = tableAt(i);
      if (tableEnd > 0) {
        flushAll();
        i = renderTable(i, tableEnd) - 1;
        continue;
      }

      const trimmed = line.trim();
      // 空行先收段落，但有序列表先留着：紧跟着的正文会并进上一项
      if (!trimmed) {
        if (!(listType === 'ol' && listItems.length)) flushParagraph();
        if (!(listType === 'ol' && listItems.length)) flushList();
        continue;
      }
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) { flushAll(); blocks.push('<hr>'); continue; }

      const heading = trimmed.match(/^(#{1,6})\s+(.*)$/);
      if (heading) {
        flushAll();
        const level = Math.min(heading[1].length, 4);
        blocks.push('<h' + level + '>' + inline(esc(heading[2])) + '</h' + level + '>');
        continue;
      }
      const ordered = trimmed.match(/^(\d+)[.)]\s+(.*)$/);
      const bullet = trimmed.match(/^[-*+]\s+(.*)$/);
      if (ordered || bullet) {
        const type = ordered ? 'ol' : 'ul';
        if (listItems.length && listType !== type) flushList();
        listType = type;
        listItems.push(esc((ordered || bullet)[ordered ? 2 : 1]));
        continue;
      }
      // 列表项之间隔了正文：正文并进上一项，编号继续；但引用另起一块
      const quote = trimmed.match(/^>\s?(.*)$/);
      if (quote) {
        flushList();
        flushParagraph();
        blocks.push('<blockquote>' + inline(esc(quote[1])) + '</blockquote>');
        continue;
      }
      if (listType === 'ol' && listItems.length) {
        listContinued = true;
        listItems[listItems.length - 1] += '\n\n' + esc(trimmed);
        continue;
      }
      if (listType) flushList();
      paragraph.push(esc(line));
    }
    flushAll();
    if (inCode && codeLines.length) blocks.push('<pre><code>' + codeLines.join('\n') + '</code></pre>');
    return blocks.join('');
  }

  function openArticle(card) {
    // 所有用户输入先转义，再由 Markdown 解析器生成受支持的标签
    const body = String(card.content || '').trim()
      ? renderMarkdown(String(card.content))
      : '<p class="reader-empty">这篇文章还没有正文，右键卡片选「编辑」补上。</p>';
    showModal(
      '<div class="modal-head"><div><h2>' + esc(articleTitle(card)) + '</h2>' +
      (card.subtitle ? '<p class="sub">' + esc(card.subtitle) + '</p>' : '') + '</div>' +
      '<button class="close-x" type="button" data-close aria-label="关闭">×</button></div>' +
      '<div class="reader">' + body + '</div>' +
      '<div class="actions">' +
      (card.url ? '<a class="btn btn-primary" href="' + esc(card.url) + '" target="_blank" rel="noopener noreferrer">打开原文</a>' : '') +
      '<button type="button" class="btn" data-close>关闭</button>' +
      '</div>'
    );
  }

  function openFromCard(card, target) {
    if (ui.editMode) return;
    const hot = target && target.closest ? target.closest('[data-hot-url]') : null;
    if (hot) { openCard(hot.dataset.hotUrl); return; }
    const app = target && target.closest ? target.closest('[data-app-url]') : null;
    if (app) { openCard(app.dataset.appUrl); return; }
    if (card.type === 'article') { openArticle(card); return; }
    openCard(card.url);
  }

  // ===== 右键 / 长按菜单 =====
  let menuTarget = null;
  let longPressTimer = null;
  let longPressPoint = null;
  // 菜单弹出后紧跟的那一次点击属于「操作菜单」，不能顺手把链接也打开。
  // 用一次性拦截而不是时间窗：手指按久一点再松手也不会漏。
  let swallowClickHandler = null;

  function releaseClickSwallow() {
    if (!swallowClickHandler) return;
    document.removeEventListener('click', swallowClickHandler, true);
    swallowClickHandler = null;
  }

  function armClickSwallow() {
    releaseClickSwallow();
    const handler = event => {
      // 菜单里的点击（包括键盘激活）不能被吞掉
      if (event.target.closest && event.target.closest('#contextMenu')) {
        releaseClickSwallow();
        return;
      }
      releaseClickSwallow();
      event.stopPropagation();
      event.preventDefault();
    };
    swallowClickHandler = handler;
    document.addEventListener('click', handler, true);
    // 2 秒内没等到点击就撤掉，不影响后续操作
    setTimeout(() => { if (swallowClickHandler === handler) releaseClickSwallow(); }, 2000);
  }

  function findCard(id) {
    return data.cards.find(c => c.id === id) || null;
  }

  // 删除改成可撤销：比原生 confirm 快，也不怕手滑
  function removeCard(card) {
    const index = data.cards.indexOf(card);
    if (index < 0) return;
    const label = card.title || card.type || '卡片';
    data.cards.splice(index, 1);
    saveData();
    renderBoard();
    toast('已删除「' + label + '」', {
      action: {
        label: '撤销',
        onClick: () => {
          data.cards.splice(Math.min(index, data.cards.length), 0, card);
          saveData();
          renderBoard();
          toast('已撤销删除');
        }
      }
    });
  }

  function removeFolderItem(card, index) {
    const items = card.items || [];
    const removed = items[index];
    if (!removed) return;
    const label = removed.name || '应用';
    items.splice(index, 1);
    saveData();
    renderBoard();
    toast('已删除「' + label + '」', {
      action: {
        label: '撤销',
        onClick: () => {
          items.splice(index, 0, removed);
          saveData();
          renderBoard();
          toast('已撤销删除');
        }
      }
    });
  }

  // 触屏不产生 HTML5 拖拽事件：用上下移动代替（桌面端继续支持拖拽）
  function moveCard(card, dir) {
    const sameCat = data.cards.filter(c => c.category === card.category);
    const target = sameCat[sameCat.indexOf(card) + dir];
    if (!target) return false;
    data.cards.splice(data.cards.indexOf(card), 1);
    data.cards.splice(data.cards.indexOf(target) + (dir > 0 ? 1 : 0), 0, card);
    saveData();
    renderBoard();
    return true;
  }

  function closeContextMenu() {
    if (!el.contextMenu || el.contextMenu.hidden) return;
    el.contextMenu.hidden = true;
    el.contextMenu.innerHTML = '';
    menuTarget = null;
  }

  function sizeChips(field, values, current) {
    return '<div class="menu-group"><span>' + (field === 'cols' ? '宽度' : '高度') + '</span><div class="menu-chips">' +
      values.map(n => '<button type="button" data-menu="size" data-field="' + field + '" data-value="' + n + '"' +
        (Number(current) === n ? ' class="active" aria-pressed="true"' : ' aria-pressed="false"') + '>' + n + '</button>').join('') +
      '</div></div>';
  }

  function cardMenuHtml(card, canUp, canDown) {
    return '<div class="menu-title">' + esc(card.title || card.type || '卡片') + '</div>' +
      (card.url ? '<button type="button" data-menu="open">打开链接</button>' : '') +
      (card.type === 'article' ? '<button type="button" data-menu="read">阅读全文</button>' : '') +
      '<button type="button" data-menu="edit">编辑…</button>' +
      '<button type="button" data-menu="move" data-dir="-1"' + (canUp ? '' : ' disabled') + '>上移</button>' +
      '<button type="button" data-menu="move" data-dir="1"' + (canDown ? '' : ' disabled') + '>下移</button>' +
      sizeChips('cols', [1, 2, 4], Number(card.cols) || 1) +
      sizeChips('rows', [1, 2], Number(card.rows) || 1) +
      '<div class="menu-sep"></div>' +
      '<button type="button" class="danger" data-menu="delete">删除</button>';
  }

  function itemMenuHtml(item) {
    return '<div class="menu-title">' + esc(item.name || '应用') + '</div>' +
      (item.url ? '<button type="button" data-menu="open">打开链接</button>' : '') +
      '<button type="button" data-menu="edit">编辑链接…</button>' +
      '<div class="menu-sep"></div>' +
      '<button type="button" class="danger" data-menu="delete">删除</button>';
  }

  // target: { cardId, itemIndex }；itemIndex 为 -1 表示整张卡片
  function openContextMenu(target, x, y) {
    if (!el.contextMenu) return;
    const card = findCard(target.cardId);
    if (!card) return;
    const item = target.itemIndex >= 0 ? (card.items || [])[target.itemIndex] : null;
    if (target.itemIndex >= 0 && !item) return;
    menuTarget = target;
    const sameCat = data.cards.filter(c => c.category === card.category);
    const pos = sameCat.indexOf(card);
    el.contextMenu.innerHTML = item
      ? itemMenuHtml(item)
      : cardMenuHtml(card, pos > 0, pos >= 0 && pos < sameCat.length - 1);
    el.contextMenu.hidden = false;
    // 桌面端贴着鼠标，靠边时往回收；≤600px 走底部抽屉样式，不需要定位
    if (window.innerWidth > 600) {
      const rect = el.contextMenu.getBoundingClientRect();
      el.contextMenu.style.left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)) + 'px';
      el.contextMenu.style.top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)) + 'px';
    } else {
      el.contextMenu.style.left = '';
      el.contextMenu.style.top = '';
    }
    const first = el.contextMenu.querySelector('button');
    if (first) first.focus({ preventScroll: true });
    armClickSwallow();
  }

  function handleMenuAction(btn) {
    if (!menuTarget) return;
    const card = findCard(menuTarget.cardId);
    if (!card) { closeContextMenu(); return; }
    const itemIndex = menuTarget.itemIndex;
    const action = btn.dataset.menu;

    if (action === 'size') {
      const field = btn.dataset.field === 'rows' ? 'rows' : 'cols';
      card[field] = gridNumber(btn.dataset.value, 1);
      saveData();
      renderBoard();
      closeContextMenu();
      toast('已调整为 ' + gridNumber(card.cols, 1) + ' × ' + gridNumber(card.rows, 1) + ' 格');
      return;
    }

    closeContextMenu();
    if (action === 'open') {
      openCard(itemIndex >= 0 ? (card.items[itemIndex] || {}).url : card.url);
      return;
    }
    if (action === 'read') {
      openArticle(card);
      return;
    }
    if (action === 'edit') {
      if (itemIndex >= 0) openLinkDialog(card.id, itemIndex);
      else openCardDialog(card.id);
      return;
    }
    if (action === 'move') {
      const dir = Number(btn.dataset.dir) || -1;
      if (moveCard(card, dir)) toast(dir < 0 ? '已上移' : '已下移');
      else toast(dir < 0 ? '已经是最前面了' : '已经是最后面了');
      return;
    }
    if (action === 'delete') {
      if (itemIndex >= 0) removeFolderItem(card, itemIndex);
      else removeCard(card);
    }
  }

  function toggleEditMode() {
    ui.editMode = !ui.editMode;
    saveUI();
    renderBoard();
    if (!ui.editMode) { toast('已退出编辑模式'); return; }
    // 触屏没有 HTML5 拖拽，别提示一个用不了的操作
    const touchOnly = window.matchMedia && window.matchMedia('(hover: none)').matches;
    toast(touchOnly ? '编辑模式：长按卡片可编辑、上下移动、删除' : '已进入编辑模式，可拖拽排序或右键编辑');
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
      activateCategory(btn.dataset.category);
    });
    if (el.tabbar) {
      el.tabbar.addEventListener('click', event => {
        const btn = event.target.closest('[data-category]');
        if (!btn) return;
        activateCategory(btn.dataset.category);
        // 切分类回到顶部，手机上不会停在上一个分类的滚动位置
        if (el.boardScroll) el.boardScroll.scrollTop = 0;
      });
    }
    if (el.mobileEdit) el.mobileEdit.addEventListener('click', toggleEditMode);
    document.querySelectorAll('[data-nav="home"]').forEach(btn => {
      btn.addEventListener('click', () => activateCategory('home'));
    });

    el.board.addEventListener('click', event => {
      if (event.target.closest('[data-add-card]')) {
        openCardDialog();
        return;
      }
      const moreBtn = event.target.closest('[data-more]');
      if (moreBtn) {
        const cardEl = moreBtn.closest('.card');
        if (!cardEl) return;
        event.stopPropagation();
        const rect = moreBtn.getBoundingClientRect();
        openContextMenu({ cardId: cardEl.dataset.id, itemIndex: -1 }, rect.left, rect.bottom + 6);
        return;
      }
      if (event.target.closest('[data-empty-add]')) {
        openCardDialog();
        return;
      }
      const opBtn = event.target.closest('[data-op]');
      const cardEl = event.target.closest('.card');
      if (!cardEl) return;
      const card = data.cards.find(c => c.id === cardEl.dataset.id);
      if (!card) return;
      if (opBtn) {
        event.stopPropagation();
        if (opBtn.dataset.op === 'edit') openCardDialog(card.id);
        if (opBtn.dataset.op === 'delete') removeCard(card);
        return;
      }
      // 编辑模式下点击卡片正文 / 热搜 / 子项均不跳转
      if (ui.editMode) return;
      openFromCard(card, event.target);
    });

    el.board.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const cardEl = event.target.closest('.card');
      if (!cardEl) return;
      if (event.target !== cardEl && !event.target.matches('[data-hot-url], [data-app-url]')) return;
      const card = data.cards.find(c => c.id === cardEl.dataset.id);
      if (!card) return;
      event.preventDefault();
      openFromCard(card, event.target);
    });

    // 长按计时器：手指抬起 / 移动超过 10px / 系统取消都算放弃
    const cancelLongPress = () => {
      clearTimeout(longPressTimer);
      longPressTimer = null;
      longPressPoint = null;
    };

    // 右键：卡片菜单；在文件夹的某个应用上右键则只针对那一个链接
    el.board.addEventListener('contextmenu', event => {
      if (event.target.closest('[data-add-card]')) return;
      const cardEl = event.target.closest('.card');
      if (!cardEl) return;
      event.preventDefault();
      cancelLongPress();
      const appEl = event.target.closest('[data-app-index]');
      openContextMenu(
        { cardId: cardEl.dataset.id, itemIndex: appEl ? Number(appEl.dataset.appIndex) : -1 },
        event.clientX,
        event.clientY
      );
    });

    // 手机上没右键，靠长按 500ms 打开同一个菜单
    let longPressOpened = false;
    el.board.addEventListener('pointerdown', event => {
      if (event.pointerType === 'mouse') return;
      if (event.target.closest('[data-add-card]')) return;
      const cardEl = event.target.closest('.card');
      if (!cardEl) return;
      longPressOpened = false;
      const appEl = event.target.closest('[data-app-index]');
      const target = { cardId: cardEl.dataset.id, itemIndex: appEl ? Number(appEl.dataset.appIndex) : -1 };
      longPressPoint = { x: event.clientX, y: event.clientY };
      clearTimeout(longPressTimer);
      longPressTimer = setTimeout(() => {
        longPressTimer = null;
        if (!longPressPoint) return;
        longPressOpened = true;
        openContextMenu(target, longPressPoint.x, longPressPoint.y);
        if (navigator.vibrate) navigator.vibrate(12);
      }, 500);
    });
    // 松手时再上拦截：菜单是这次长按开的，那一次点击不能把链接也打开
    const endLongPress = () => {
      cancelLongPress();
      if (longPressOpened) {
        longPressOpened = false;
        armClickSwallow();
      }
    };
    el.board.addEventListener('pointerup', endLongPress);
    el.board.addEventListener('pointercancel', endLongPress);
    el.board.addEventListener('pointerleave', cancelLongPress);
    el.board.addEventListener('pointermove', event => {
      if (!longPressPoint) return;
      if (Math.abs(event.clientX - longPressPoint.x) > 10 || Math.abs(event.clientY - longPressPoint.y) > 10) cancelLongPress();
    });

    el.contextMenu.addEventListener('click', event => {
      const btn = event.target.closest('[data-menu]');
      if (btn) handleMenuAction(btn);
    });

    // 新的一次按下先解除拦截（否则会吃掉菜单里真正要点的那一下）；
    // 点空白收起菜单时再重新上拦截，让这一次点击只用于「关菜单」
    document.addEventListener('pointerdown', event => {
      releaseClickSwallow();
      if (el.contextMenu.hidden) return;
      if (event.target.closest('#contextMenu')) return;
      closeContextMenu();
      // 点的是另一张卡片：只用来关菜单，别顺手打开它
      if (event.target.closest('.card')) armClickSwallow();
    }, true);
    window.addEventListener('resize', closeContextMenu);
    window.addEventListener('scroll', closeContextMenu, true);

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
    document.getElementById('dockApps').addEventListener('click', toggleEditMode);
    document.getElementById('dockAdd').addEventListener('click', () => openCardDialog());
    document.getElementById('dockBottomAdd').addEventListener('click', () => openCardDialog());
    el.editToggle.addEventListener('click', toggleEditMode);
    // 切回标签页时顺手刷一次（手机上经常是「放着很久再打开」）
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refreshWidgets();
    });
    // 右上角状态：点一下就能登录 / 重试同步
    if (el.syncBadge) {
      el.syncBadge.addEventListener('click', async () => {
        if (api.authed && api.lastError) {
          const ok = await saveToApi(false);
          if (!ok) toast('仍然无法同步：' + summarizeError(api.lastError), true);
          return;
        }
        openSettings();
      });
    }

    el.importFile.addEventListener('change', () => {
      const file = el.importFile.files && el.importFile.files[0];
      if (!file) { el.importFile.value = ''; return; }
      const pushToApi = pendingImportPush;
      const finishImport = () => {
        el.importFile.value = '';
        pendingImportPush = false;
      };
      const reader = new FileReader();
      reader.onload = async () => {
        let parsed;
        try {
          parsed = normalize(JSON.parse(String(reader.result)));
        } catch (_) {
          toast('导入失败：JSON 格式不正确', true);
          finishImport();
          return;
        }
        if (pushToApi && !api.authed) { toast('请先登录 D1', true); finishImport(); return; }
        const message = pushToApi
          ? '导入会替换本地缓存，并立即覆盖 D1 中的全部数据，确定继续吗？'
          : '导入只会替换本浏览器的本地缓存，不会覆盖 D1。确定继续吗？';
        if (!window.confirm(message)) { finishImport(); return; }
        clearTimeout(apiTimer);
        apiTimer = null;
        data = parsed;
        // 备份文件里的 updatedAt 是导出那一刻的版本，留着会让整包保存被当成旧数据拒掉
        delete data.updatedAt;
        saveData({ skipApi: true });
        renderAll();
        if (pushToApi) {
          // 用户已经确认覆盖，这是明确的整包写入，不再做版本比对
          const ok = await saveToApi(false);
          toast(ok ? '已导入并覆盖 D1' : '已导入本地，覆盖 D1 失败：' + summarizeError(api.lastError), !ok);
        } else {
          toast('已导入数据（仅本地，未同步 D1）');
        }
        finishImport();
      };
      reader.onerror = () => {
        toast('导入失败：无法读取文件', true);
        finishImport();
      };
      reader.readAsText(file);
    });
    // 用户取消系统文件选择器或确认框时都要清空 input，保证同一文件可再次选择
    el.importFile.addEventListener('cancel', () => {
      el.importFile.value = '';
      pendingImportPush = false;
    });
    window.addEventListener('focus', () => {
      if (!el.importFile.files || !el.importFile.files.length) el.importFile.value = '';
    });

    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !el.contextMenu.hidden) { closeContextMenu(); return; }
      if (event.key === 'Escape' && !el.modalRoot.hidden) closeModal();
      if (event.key === '/' && el.modalRoot.hidden && document.activeElement !== el.searchInput) {
        event.preventDefault();
        el.searchInput.focus();
      }
    });
  }

  function init() {
    // 本地没有缓存、但可能已登录：先别渲染演示数据，等拉取结果（最多 8 秒）
    boardPending = Boolean(api.baseUrl) && !dataDirty && !storageGet(DATA_KEY);
    renderAll();
    initEvents();
    updateSyncBadge();
    updateClock();
    setInterval(updateClock, 30000);
    // 会话在 HttpOnly Cookie 里，浏览器会一直带着：
    // 打开页面就先静默拉一次，成功就是最新 D1 数据，401 则老老实实显示演示数据。
    // 本地有未同步改动时跳过自动拉取，别在页面加载时弹确认框把它盖掉。
    if (api.baseUrl && !dataDirty) {
      const settle = () => {
        clearTimeout(pendingGuard);
        pendingGuard = null;
        boardPending = false;
      };
      // 网络卡住也不能一直空着：超时就回到本地缓存或演示数据
      pendingGuard = setTimeout(() => {
        if (!boardPending) return;
        settle();
        renderAll();
      }, 8000);
      loadFromApi(false).then(ok => {
        settle();
        api.authed = Boolean(ok);
        if (!ok && !storageGet(DATA_KEY)) {
          api.lastError = '未登录：当前显示的是演示数据，登录后会自动从 D1 加载';
        }
        renderAll();
        saveApi();
        updateApiStatus();
      });
    }
  }

  init();
})();
