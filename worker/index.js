const SETTINGS_KEYS = ['engine', 'wallpaper', 'anniversary', 'weather', 'categories', 'version'];
const CARD_BASE_KEYS = ['id', 'category', 'type', 'title', 'subtitle', 'url', 'mark', 'color', 'cols', 'rows', 'sort_order'];
// 无状态会话：HMAC-SHA256 签名 Cookie，有效期 30 天，不再写入 D1
const SESSION_MAX_AGE = 30 * 24 * 60 * 60;
const MIN_SESSION_SECRET_LENGTH = 32;
// 湿塔复刻版状态文档：单个 id='default' 的 JSON 行，带乐观锁版本
const CLONE_STATE_ID = 'default';
const MAX_CLONE_CARDS = 500;
const MAX_CLONE_SITES = 200;
const MAX_CLONE_FOLDER_ITEMS = 100;
const MAX_CLONE_TEXT = 1000;
// 请求体上限 1MB；超出后直接返回 413
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_CARDS = 500;
const MAX_HOT_SEARCH = 100;
const MIN_PBKDF2_ITERATIONS = 100000;
// Workers 运行时的 PBKDF2 迭代上限就是 10 万；更高的哈希在线上永远验不过，属于配置错误
const MAX_PBKDF2_ITERATIONS = 100000;
// 登录失败限流：按 IP 在单个实例的内存里计数，连错 10 次锁 10 分钟
const LOGIN_MAX_FAILURES = 10;
const LOGIN_BLOCK_MS = 10 * 60 * 1000;
const LOGIN_MAX_TRACKED = 1000;
const loginFailures = new Map();

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function corsHeaders(request, env) {
  const headers = { Vary: 'Origin', 'Cache-Control': 'no-store' };
  const origin = request.headers.get('Origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (origin && allowed.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Credentials'] = 'true';
    headers['Access-Control-Allow-Methods'] = 'GET,PUT,POST,OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization';
  }
  return headers;
}

function json(data, status, request, env, extra) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    ...corsHeaders(request, env),
    ...(extra || {})
  };
  return new Response(data === null ? null : JSON.stringify(data), { status, headers });
}

// 所有写操作都要求白名单 Origin 或明确无 Origin 的非浏览器请求；
// Sec-Fetch-Site 明确标记 cross-site 时直接拒绝。
function guardWriteRequest(request, env) {
  const origin = request.headers.get('Origin');
  if (origin) {
    const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!allowed.includes(origin)) {
      throw new HttpError(403, 'Origin 不在白名单中');
    }
  }
  const fetchSite = request.headers.get('Sec-Fetch-Site');
  if (fetchSite === 'cross-site') {
    throw new HttpError(403, '跨站写请求已被拒绝');
  }
}

async function readJson(request) {
  const contentType = String(request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw new HttpError(400, 'Content-Type 必须是 application/json');
  }
  const declaredLength = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    throw new HttpError(413, '请求体超过 1MB 限制');
  }
  let text;
  try {
    text = await request.text();
  } catch (_) {
    throw new HttpError(400, '无法读取请求体');
  }
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    throw new HttpError(413, '请求体超过 1MB 限制');
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (_) {
    throw new HttpError(400, '请求体不是合法 JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, '请求体必须是 JSON 对象');
  }
  return parsed;
}

function bytesToHex(bytes) {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0) throw new Error('非法十六进制字符串');
  const out = new Uint8Array(Math.floor(hex.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function timingSafeEqual(a, b) {
  const aa = String(a);
  const bb = String(b);
  if (aa.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < aa.length; i++) diff |= aa.charCodeAt(i) ^ bb.charCodeAt(i);
  return diff === 0;
}

function b64urlEncode(bytes) {
  let binary = '';
  new Uint8Array(bytes).forEach(b => { binary += String.fromCharCode(b); });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlEncodeString(text) {
  return b64urlEncode(new TextEncoder().encode(String(text)));
}

function b64urlDecode(text) {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('非法 base64url 字符串');
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function hmacSha256B64Url(text, secret) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(String(secret)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(String(text)));
  return b64urlEncode(new Uint8Array(signature));
}

// 新格式：pbkdf2$<iterations>$<saltHex>$<hashHex>；旧格式 salt:hash 继续兼容
async function verifyPassword(input, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const passwordBytes = new TextEncoder().encode(String(input == null ? '' : input));
  if (stored.startsWith('pbkdf2$')) {
    const parts = stored.trim().split('$');
    if (parts.length !== 4) return false;
    const iterations = Number(parts[1]);
    if (!Number.isInteger(iterations) || iterations < MIN_PBKDF2_ITERATIONS) return false;
    // 超过运行时上限的哈希永远不会成功，必须报成配置错误：
    // 否则线上登录只会返回"密码错误"，日志里一点线索都没有。
    if (iterations > MAX_PBKDF2_ITERATIONS) {
      throw new HttpError(500, 'ADMIN_PASSWORD_HASH 的 PBKDF2 迭代次数超过 Workers 上限 100000，请用 scripts/hash-password.mjs 重新生成');
    }
    try {
      const salt = hexToBytes(parts[2]);
      const expected = parts[3].toLowerCase();
      if (!salt.length || !/^[0-9a-f]+$/.test(expected)) return false;
      const key = await crypto.subtle.importKey('raw', passwordBytes, 'PBKDF2', false, ['deriveBits']);
      const bits = await crypto.subtle.deriveBits(
        { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
        key,
        expected.length * 4
      );
      return timingSafeEqual(bytesToHex(new Uint8Array(bits)), expected);
    } catch (_) {
      return false;
    }
  }
  const [saltHex, hashHex] = stored.split(':');
  if (!saltHex || !hashHex || hashHex.includes(':')) return false;
  try {
    const salt = hexToBytes(saltHex.trim());
    const payload = new Uint8Array(salt.length + passwordBytes.length);
    payload.set(salt, 0);
    payload.set(passwordBytes, salt.length);
    const digest = await crypto.subtle.digest('SHA-256', payload);
    return timingSafeEqual(bytesToHex(new Uint8Array(digest)), hashHex.trim().toLowerCase());
  } catch (_) {
    return false;
  }
}

function getSessionSecret(env) {
  const secret = env.SESSION_SECRET;
  if (typeof secret !== 'string' || secret.length < MIN_SESSION_SECRET_LENGTH) {
    throw new HttpError(500, '服务端未配置 SESSION_SECRET（至少 ' + MIN_SESSION_SECRET_LENGTH + ' 个字符）');
  }
  return secret;
}

// 无状态会话：payload 为 base64url(JSON{ sub, iat, exp })，签名部分是 HMAC-SHA256(payload)。
// D1 不再保存任何会话行；吊销全部会话只需轮换 SESSION_SECRET 或修改管理员密码哈希。
async function createSession(env) {
  const secret = getSessionSecret(env);
  const now = Date.now();
  const exp = now + SESSION_MAX_AGE * 1000;
  const payload = b64urlEncodeString(JSON.stringify({ sub: 'admin', iat: now, exp }));
  const signature = await hmacSha256B64Url(payload, secret);
  return { token: payload + '.' + signature, exp };
}

async function verifySession(token, env) {
  const secret = getSessionSecret(env);
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, signature] = parts;
  if (!/^[A-Za-z0-9_-]+$/.test(payload) || !/^[A-Za-z0-9_-]+$/.test(signature)) return false;
  const expected = await hmacSha256B64Url(payload, secret);
  if (!timingSafeEqual(signature, expected)) return false;
  let claims;
  try {
    claims = JSON.parse(new TextDecoder().decode(b64urlDecode(payload)));
  } catch (_) {
    return false;
  }
  if (!claims || typeof claims !== 'object' || claims.sub !== 'admin') return false;
  return Number.isFinite(claims.exp) && Date.now() <= claims.exp;
}

// 单实例内存计数：换一个边缘节点就重新计数，作用是抬高暴力破解成本，不是硬墙。
function loginBlockRemaining(ip) {
  const entry = loginFailures.get(ip);
  if (!entry) return 0;
  const left = entry.blockedUntil - Date.now();
  return left > 0 ? left : 0;
}

function recordLoginFailure(ip) {
  if (loginFailures.size > LOGIN_MAX_TRACKED) {
    const now = Date.now();
    for (const [key, entry] of loginFailures) {
      if (entry.blockedUntil <= now && entry.count === 0) loginFailures.delete(key);
    }
    // 极端情况下还是太大就直接清空：宁可短暂放宽，也不让内存无限增长
    if (loginFailures.size > LOGIN_MAX_TRACKED) loginFailures.clear();
  }
  const entry = loginFailures.get(ip) || { count: 0, blockedUntil: 0 };
  entry.count += 1;
  if (entry.count >= LOGIN_MAX_FAILURES) {
    entry.blockedUntil = Date.now() + LOGIN_BLOCK_MS;
    entry.count = 0;
  }
  loginFailures.set(ip, entry);
}

function clearLoginFailures(ip) {
  loginFailures.delete(ip);
}

function getCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(idx + 1).trim()); } catch (_) { return ''; }
  }
  return '';
}

function sessionCookie(token, request, maxAge) {
  // 同一注册域名下的 nav. → api. 属于同站请求，Secure + SameSite 就能带上；
  // Safari 对同站子资源的 None 也不拦，两种域名都能用。
  const isHttps = request.url.startsWith('https:');
  const sameSite = isHttps ? 'SameSite=None; Secure' : 'SameSite=Lax';
  return 'nav_session=' + encodeURIComponent(token) + '; Path=/; HttpOnly; ' + sameSite + '; Max-Age=' + maxAge;
}

// 只有一种凭据：HttpOnly Cookie。浏览器负责保存与续期（30 天），
// 不需要把 token 交给页面脚本，也不会再出现“读得到、写不了”的分裂状态。
async function requireAuth(request, env) {
  return verifySession(getCookie(request, 'nav_session'), env);
}

function rowToCard(row) {
  let extra = {};
  try { extra = JSON.parse(row.extra_json || '{}'); } catch (_) { /* ignore */ }
  if (extra === null || typeof extra !== 'object' || Array.isArray(extra)) extra = {};
  // 规范列放在最后，防止 extra_json 中的同名字段覆盖 id/url 等关键数据
  return {
    ...extra,
    id: row.id,
    category: row.category,
    type: row.type,
    title: row.title,
    subtitle: row.subtitle,
    url: row.url,
    mark: row.mark,
    color: row.color,
    cols: row.cols,
    rows: row.rows
  };
}

function cardToBindings(card, sortOrder, now) {
  const extra = {};
  for (const key of Object.keys(card || {})) {
    if (!CARD_BASE_KEYS.includes(key) && key !== 'created_at' && key !== 'updated_at') extra[key] = card[key];
  }
  return [
    String(card.id || crypto.randomUUID()),
    String(card.category || 'home'),
    String(card.type || 'link'),
    String(card.title || ''),
    String(card.subtitle || ''),
    String(card.url || ''),
    String(card.mark || ''),
    String(card.color || ''),
    Number(card.cols) || 1,
    Number(card.rows) || 1,
    Number(sortOrder) || 0,
    JSON.stringify(extra),
    Number(card.created_at) || now,
    now
  ];
}

function validateCard(card) {
  if (!card || typeof card !== 'object' || Array.isArray(card)) {
    throw new HttpError(400, '卡片必须是 JSON 对象');
  }
  if (card.url && !isHttpUrl(card.url)) throw new HttpError(400, '卡片 URL 仅支持 http/https');
  return card;
}

function isHttpUrl(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

function validateCards(cards) {
  if (!Array.isArray(cards)) throw new HttpError(400, 'cards 必须是数组');
  if (cards.length > MAX_CARDS) throw new HttpError(413, '卡片数量超过 ' + MAX_CARDS + ' 限制');
  cards.forEach(validateCard);
  return cards;
}

function validateHotItems(items) {
  if (!Array.isArray(items)) throw new HttpError(400, 'hotSearch 必须是数组');
  if (items.length > MAX_HOT_SEARCH) throw new HttpError(413, '热搜数量超过 ' + MAX_HOT_SEARCH + ' 限制');
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new HttpError(400, '热搜条目必须是 JSON 对象');
    if (item.url && !isHttpUrl(item.url)) throw new HttpError(400, '热搜 URL 仅支持 http/https');
  }
  return items;
}

// 所有写路径统一更新 meta.updated_at，保持客户端同步时间戳一致
function touchUpdatedAt(env, now) {
  return env.DB.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES('updated_at', ?)").bind(String(now));
}

async function readUpdatedAt(env) {
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key='updated_at'").first();
  return Number(row?.value || 0);
}

async function getState(env) {
  const settingsRows = await env.DB.prepare('SELECT key, value FROM settings').all();
  const settings = {};
  for (const row of settingsRows.results || []) {
    try { settings[row.key] = JSON.parse(row.value); } catch (_) { settings[row.key] = row.value; }
  }
  const cardRows = await env.DB.prepare('SELECT * FROM cards ORDER BY sort_order ASC').all();
  const hotRows = await env.DB.prepare('SELECT * FROM hot_search ORDER BY sort_order ASC').all();
  return {
    version: settings.version == null ? 1 : settings.version,
    engine: settings.engine || 'baidu',
    wallpaper: settings.wallpaper || { style: 'hill', blur: 0, dim: 0.1 },
    anniversary: settings.anniversary || { title: '纪念日', date: '2020-05-20' },
    weather: settings.weather || {},
    categories: settings.categories || [{ id: 'home', name: '主页' }],
    hotSearch: (hotRows.results || []).map(r => ({ title: r.title, url: r.url })),
    cards: (cardRows.results || []).map(rowToCard),
    updatedAt: await readUpdatedAt(env)
  };
}

async function replaceState(env, state, now) {
  const statements = [];
  for (const key of SETTINGS_KEYS) {
    const value = state[key] == null ? (key === 'version' ? 1 : '') : state[key];
    statements.push(env.DB.prepare('INSERT OR REPLACE INTO settings(key, value, updated_at) VALUES(?, ?, ?)').bind(key, JSON.stringify(value), now));
  }
  statements.push(env.DB.prepare('DELETE FROM cards'));
  (state.cards || []).forEach((card, index) => {
    statements.push(env.DB.prepare(
      'INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
    ).bind(...cardToBindings(card, index, now)));
  });
  statements.push(env.DB.prepare('DELETE FROM hot_search'));
  (state.hotSearch || []).forEach((item, index) => {
    statements.push(env.DB.prepare('INSERT INTO hot_search(id, title, url, sort_order) VALUES(?,?,?,?)').bind(
      'hot-' + index + '-' + crypto.randomUUID().slice(0, 8),
      String(item.title || ''),
      String(item.url || ''),
      index
    ));
  });
  statements.push(touchUpdatedAt(env, now));
  await env.DB.batch(statements);
  return { ok: true, updatedAt: now };
}

// 热搜代理：百度这个接口不带 CORS，浏览器直连会被拦；在边缘抓一次，缓存 10 分钟。
// 缓存只存上游 JSON，不存 CORS 头：否则首个请求的 Origin 会被固化并复用到其他白名单来源。
async function hotBoard(request, env) {
  const cache = caches.default;
  const cacheKey = new Request(new URL('/api/widget/hot', new URL(request.url).origin).toString(), { method: 'GET' });
  const headers = {
    ...corsHeaders(request, env),
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'public, max-age=600'
  };
  let payload = null;
  const hit = await cache.match(cacheKey);
  if (hit) {
    try { payload = await hit.json(); } catch (_) { payload = null; }
  }

  if (!payload) {
    const items = [];
    try {
      const upstream = await fetch('https://top.baidu.com/api/board?platform=wise&tab=realtime', {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36',
          Referer: 'https://top.baidu.com/board?tab=realtime'
        }
      });
      if (upstream.ok) {
        const upstreamPayload = await upstream.json();
        const seen = new Set();
        // 结构随版本变过几次：递归找带 word 的节点，别写死层级
        const walk = node => {
          if (Array.isArray(node)) { node.forEach(walk); return; }
          if (!node || typeof node !== 'object') return;
          if (typeof node.word === 'string' && node.word.trim()) {
            const title = node.word.trim();
            if (!seen.has(title) && items.length < 10) {
              seen.add(title);
              items.push({
                title,
                url: typeof node.url === 'string' && /^https?:\/\//.test(node.url)
                  ? node.url
                  : 'https://www.baidu.com/s?wd=' + encodeURIComponent(title)
              });
            }
            return;
          }
          Object.values(node).forEach(walk);
        };
        walk(upstreamPayload && upstreamPayload.data && upstreamPayload.data.cards);
      }
    } catch (error) {
      console.error('热搜抓取失败', error);
    }
    payload = { items, updatedAt: Date.now() };
    // 空结果不写缓存，下次请求还能再试
    if (items.length) {
      await cache.put(cacheKey, new Response(JSON.stringify(payload), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=600' }
      }));
    }
  }

  return new Response(JSON.stringify(payload), { status: 200, headers });
}

function validateCloneText(value, label) {
  if (value === undefined || value === null) return;
  if (typeof value !== 'string' || value.length > MAX_CLONE_TEXT) {
    throw new HttpError(400, label + ' 必须是不超过 ' + MAX_CLONE_TEXT + ' 字符的字符串');
  }
}

// 图标只允许 assets 下的文件名（或带 assets/ 前缀）与 http/https URL，
// 拒绝 javascript:、data: 以及带 ../ 的路径，降低前端直接拼 HTML 带来的注入面。
function validateCloneAssetRef(value, label) {
  if (typeof value !== 'string' || !value || value.length > 2048) {
    throw new HttpError(400, label + ' 必须是合法的资源名或 http/https URL');
  }
  if (/^https?:\/\//i.test(value)) {
    if (!isHttpUrl(value)) throw new HttpError(400, label + ' 仅支持 http/https');
    return;
  }
  if (value.includes('..') || !/^(?:assets\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) {
    throw new HttpError(400, label + ' 只能是 assets 目录下的文件名或 http/https URL');
  }
}

function validateCloneCard(card, index) {
  const label = '第 ' + (index + 1) + ' 张卡片';
  if (!card || typeof card !== 'object' || Array.isArray(card)) {
    throw new HttpError(400, label + '必须是 JSON 对象');
  }
  if (typeof card.type !== 'string' || !card.type.trim() || card.type.length > 50) {
    throw new HttpError(400, label + '缺少合法的 type');
  }
  for (const field of ['t', 's', 'name', 'title', 'subtitle', 'cls']) {
    validateCloneText(card[field], label + '的 ' + field);
  }
  if (card.icon !== undefined && card.icon !== null && card.icon !== '') {
    validateCloneAssetRef(card.icon, label + '的 icon');
  }
  if (card.url !== undefined && card.url !== null && card.url !== '') {
    if (typeof card.url !== 'string' || !isHttpUrl(card.url)) {
      throw new HttpError(400, label + '的 url 仅支持 http/https');
    }
  }
  if (card.size !== undefined && !['s', 'm', 'l'].includes(card.size)) {
    throw new HttpError(400, label + '的 size 只能是 s/m/l');
  }
  if (card.items !== undefined) {
    if (!Array.isArray(card.items)) throw new HttpError(400, label + '的 items 必须是数组');
    if (card.items.length > MAX_CLONE_FOLDER_ITEMS) {
      throw new HttpError(413, label + '的文件夹条目超过 ' + MAX_CLONE_FOLDER_ITEMS + ' 限制');
    }
    card.items.forEach((item, itemIndex) => {
      const itemLabel = label + '文件夹第 ' + (itemIndex + 1) + ' 项';
      if (!Array.isArray(item) || item.length !== 3) {
        throw new HttpError(400, itemLabel + '必须是 [名称, 图标, 链接]');
      }
      if (typeof item[0] !== 'string' || !item[0].trim() || item[0].length > MAX_CLONE_TEXT) {
        throw new HttpError(400, itemLabel + '名称不合法');
      }
      validateCloneAssetRef(item[1], itemLabel + '图标');
      if (typeof item[2] !== 'string' || !isHttpUrl(item[2])) {
        throw new HttpError(400, itemLabel + '链接仅支持 http/https');
      }
    });
  }
}

function validateCloneCards(cards) {
  if (!Array.isArray(cards)) throw new HttpError(400, 'cards 必须是数组');
  if (cards.length > MAX_CLONE_CARDS) throw new HttpError(413, '卡片数量超过 ' + MAX_CLONE_CARDS + ' 限制');
  cards.forEach(validateCloneCard);
  return cards;
}

function validateCloneSites(sites) {
  if (!Array.isArray(sites)) throw new HttpError(400, 'sites 必须是数组');
  if (sites.length > MAX_CLONE_SITES) throw new HttpError(413, '站点数量超过 ' + MAX_CLONE_SITES + ' 限制');
  sites.forEach((site, index) => {
    const label = '第 ' + (index + 1) + ' 个站点';
    if (!Array.isArray(site) || site.length !== 3) {
      throw new HttpError(400, label + '必须是 [名称, 图标, 链接]');
    }
    if (typeof site[0] !== 'string' || !site[0].trim() || site[0].length > 200) {
      throw new HttpError(400, label + '名称不合法');
    }
    validateCloneAssetRef(site[1], label + '图标');
    if (typeof site[2] !== 'string' || !isHttpUrl(site[2])) {
      throw new HttpError(400, label + '链接仅支持 http/https');
    }
  });
  return sites;
}

async function getCloneState(env) {
  const row = await env.DB.prepare('SELECT data, updated_at FROM clone_state WHERE id=?').bind(CLONE_STATE_ID).first();
  if (!row) return { exists: false, cards: null, sites: null, updatedAt: 0 };
  let parsed;
  try {
    parsed = JSON.parse(row.data);
  } catch (_) {
    throw new HttpError(500, 'D1 中的页面数据已损坏');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(500, 'D1 中的页面数据已损坏');
  }
  return {
    exists: true,
    cards: Array.isArray(parsed.cards) ? parsed.cards : [],
    sites: Array.isArray(parsed.sites) ? parsed.sites : [],
    updatedAt: Number(row.updated_at) || 0
  };
}

// 整包写入 clone_state 单行；带 baseUpdatedAt 时用单条带守卫的 UPDATE 做原子 CAS，
// 不会像先查后写那样在并发写入时互相覆盖。不带 baseUpdatedAt 表示明确覆盖/初始化。
async function saveCloneState(env, body, now) {
  const cards = validateCloneCards(body.cards === undefined ? [] : body.cards);
  const sites = validateCloneSites(body.sites === undefined ? [] : body.sites);
  const data = JSON.stringify({ cards, sites });
  if (new TextEncoder().encode(data).length > MAX_BODY_BYTES) {
    throw new HttpError(413, '页面数据超过 1MB 限制');
  }
  const base = Number(body.baseUpdatedAt);
  if (Number.isFinite(base) && base > 0) {
    const baseValue = Math.trunc(base);
    const next = Math.max(now, baseValue + 1);
    const result = await env.DB.prepare('UPDATE clone_state SET data=?, updated_at=? WHERE id=? AND updated_at=?')
      .bind(data, next, CLONE_STATE_ID, baseValue).run();
    const changes = Number(result && result.meta && result.meta.changes);
    if (changes === 1) return { ok: true, updatedAt: next };
    const row = await env.DB.prepare('SELECT updated_at FROM clone_state WHERE id=?').bind(CLONE_STATE_ID).first();
    const current = Number(row && row.updated_at) || 0;
    throw new HttpError(409, '数据已在别处更新，请先拉取最新数据再修改', { updatedAt: current });
  }
  const row = await env.DB.prepare('SELECT updated_at FROM clone_state WHERE id=?').bind(CLONE_STATE_ID).first();
  const current = Number(row && row.updated_at) || 0;
  const next = Math.max(now, current + 1);
  await env.DB.prepare('INSERT OR REPLACE INTO clone_state(id, data, updated_at) VALUES(?, ?, ?)')
    .bind(CLONE_STATE_ID, data, next).run();
  return { ok: true, updatedAt: next };
}

async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const isWrite = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);

  if (method === 'OPTIONS') return json(null, 204, request, env);

  if (isWrite) guardWriteRequest(request, env);

  if (path === '/api/health' && method === 'GET') {
    return json({ ok: true, time: Date.now() }, 200, request, env);
  }

  // 公开的只读小组件数据（不带用户数据，不需要登录）
  if (path === '/api/widget/hot' && method === 'GET') {
    return hotBoard(request, env);
  }

  if (path === '/api/login' && method === 'POST') {
    if (!env.ADMIN_PASSWORD_HASH) {
      return json({ error: '服务端未配置 ADMIN_PASSWORD_HASH' }, 500, request, env);
    }
    // 先验证 SESSION_SECRET 配置，避免密码校验通过后才发现无法签发会话
    getSessionSecret(env);
    const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
    const blockedFor = loginBlockRemaining(clientIp);
    if (blockedFor > 0) {
      return json({ error: '登录尝试过于频繁，请稍后再试' }, 429, request, env, {
        'Retry-After': String(Math.ceil(blockedFor / 1000))
      });
    }
    const body = await readJson(request);
    if (typeof body.password !== 'string' || !body.password) {
      return json({ error: '缺少密码' }, 400, request, env);
    }
    const valid = await verifyPassword(body.password, env.ADMIN_PASSWORD_HASH);
    if (!valid) {
      recordLoginFailure(clientIp);
      return json({ error: '密码错误' }, 401, request, env);
    }
    clearLoginFailures(clientIp);
    const { token, exp } = await createSession(env);
    return json({ ok: true, expiresAt: exp }, 200, request, env, {
      'Set-Cookie': sessionCookie(token, request, SESSION_MAX_AGE)
    });
  }

  if (path === '/api/logout' && method === 'POST') {
    // 无状态会话无法在服务端吊销单个 token：清掉浏览器 Cookie，
    // 令牌本身会随过期时间失效；需要立即失效全部会话时轮换 SESSION_SECRET。
    return json({ ok: true }, 200, request, env, {
      'Set-Cookie': sessionCookie('', request, 0)
    });
  }

  // 除了登录和登出，所有读写都要有效的会话 Cookie
  if (!(await requireAuth(request, env))) {
    return json({ error: '未登录或登录已过期' }, 401, request, env);
  }

  if (path === '/api/clone/state' && method === 'GET') {
    return json(await getCloneState(env), 200, request, env);
  }

  if (path === '/api/clone/state' && method === 'PUT') {
    const body = await readJson(request);
    const saved = await saveCloneState(env, body, Date.now());
    return json(saved, 200, request, env);
  }

  if (path === '/api/state' && method === 'GET') {
    return json(await getState(env), 200, request, env);
  }

  if (path === '/api/state' && method === 'PUT') {
    const body = await readJson(request);
    const cards = validateCards(body.cards === undefined ? [] : body.cards);
    const hotSearch = validateHotItems(body.hotSearch === undefined ? [] : body.hotSearch);
    // 客户端带上它读到数据时的 updated_at：别的标签页或设备已经写过就拒绝整包覆盖
    const base = Number(body.baseUpdatedAt);
    if (Number.isFinite(base) && base > 0) {
      const current = await readUpdatedAt(env);
      if (current !== base) {
        return json({ error: '数据已在别处更新，请先拉取最新数据再修改', updatedAt: current }, 409, request, env);
      }
    }
    const now = Date.now();
    return json(await replaceState(env, { ...body, cards, hotSearch }, now), 200, request, env);
  }

  return json({ error: 'Not found' }, 404, request, env);
}

export default {
  async fetch(request, env) {
    try {
      return await handleApi(request, env);
    } catch (error) {
      if (error instanceof HttpError) {
        return json({ error: error.message, ...(error.extra || {}) }, error.status, request, env);
      }
      // 主键冲突映射为 409；其他内部错误只返回固定文案，真实原因写入日志
      console.error('API 内部错误', error);
      const isConflict = error && (error.code === 'CONSTRAINT_EXCEPTION' || /UNIQUE constraint failed/i.test(String(error.message)));
      if (isConflict) return json({ error: '资源已存在' }, 409, request, env);
      return json({ error: '服务器内部错误' }, 500, request, env);
    }
  }
};
