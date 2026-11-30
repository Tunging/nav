const SETTINGS_KEYS = ['engine', 'wallpaper', 'anniversary', 'weather', 'categories', 'version'];
const CARD_BASE_KEYS = ['id', 'category', 'type', 'title', 'subtitle', 'url', 'mark', 'color', 'cols', 'rows', 'sort_order'];
// 会话有效期 24 小时；服务端按 token 哈希存储，可随时吊销
const SESSION_MAX_AGE = 24 * 60 * 60;
// 复用现有 meta 表存放会话，避免线上 D1 额外迁移表结构
const SESSION_PREFIX = 'session:';
// 请求体上限 1MB；超出后直接返回 413
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_CARDS = 500;
const MAX_HOT_SEARCH = 100;
const MIN_PBKDF2_ITERATIONS = 100000;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function corsHeaders(request, env) {
  const headers = { Vary: 'Origin', 'Cache-Control': 'no-store' };
  const origin = request.headers.get('Origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (origin && allowed.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Credentials'] = 'true';
    headers['Access-Control-Allow-Methods'] = 'GET,POST,PUT,PATCH,DELETE,OPTIONS';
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

// 新格式：pbkdf2$<iterations>$<saltHex>$<hashHex>；旧格式 salt:hash 继续兼容
async function verifyPassword(input, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const passwordBytes = new TextEncoder().encode(String(input == null ? '' : input));
  if (stored.startsWith('pbkdf2$')) {
    const parts = stored.trim().split('$');
    if (parts.length !== 4) return false;
    const iterations = Number(parts[1]);
    if (!Number.isInteger(iterations) || iterations < MIN_PBKDF2_ITERATIONS) return false;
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

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return bytesToHex(new Uint8Array(digest));
}

function randomToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return b64urlEncode(bytes);
}

// 新建会话：库里只存 token 哈希和过期时间，明文只返回给客户端一次
async function createSession(env) {
  const token = randomToken();
  const exp = Date.now() + SESSION_MAX_AGE * 1000;
  await env.DB.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)')
    .bind(SESSION_PREFIX + await sha256Hex(token), JSON.stringify({ exp })).run();
  // 登录成功时批量清理已过期会话，避免 meta 表无限增长
  await pruneExpiredSessions(env);
  return { token, exp };
}

// 会话相关的 D1 调用异常必须向上抛 503：降级为 false 会让前端误清除登录态，
// 监控也看不到数据库故障。真实原因写日志，客户端只看到固定文案。
async function sessionDbCall(operation) {
  try {
    return await operation();
  } catch (error) {
    console.error('会话数据库操作失败', error);
    throw new HttpError(503, '数据库暂时不可用');
  }
}

// 校验会话：按哈希查库，命中且未过期才通过；发现过期立即删除该行
async function verifySession(token, env) {
  if (!token || !env.DB) return false;
  const key = SESSION_PREFIX + await sha256Hex(token);
  const row = await sessionDbCall(() =>
    env.DB.prepare('SELECT value FROM meta WHERE key=?').bind(key).first());
  if (!row) return false;
  let valid = false;
  try {
    const { exp } = JSON.parse(row.value);
    valid = Number.isFinite(exp) && Date.now() <= exp;
  } catch (_) { /* 畸形记录按过期处理 */ }
  if (valid) return true;
  // 过期或畸形记录的清理失败同样属于数据库不可用，不能静默当作未登录
  await sessionDbCall(() => env.DB.prepare('DELETE FROM meta WHERE key=?').bind(key).run());
  return false;
}

// 一次扫描并清理所有过期会话行，逐行检查避免误删正常会话
async function pruneExpiredSessions(env) {
  if (!env.DB) return;
  const rows = await sessionDbCall(() =>
    env.DB.prepare('SELECT key, value FROM meta WHERE key LIKE ?').bind(SESSION_PREFIX + '%').all());
  const now = Date.now();
  const expired = [];
  for (const row of rows.results || []) {
    try {
      const { exp } = JSON.parse(row.value);
      if (!Number.isFinite(exp) || exp <= now) expired.push(row.key);
    } catch (_) {
      expired.push(row.key);
    }
  }
  for (const key of expired) {
    await sessionDbCall(() => env.DB.prepare('DELETE FROM meta WHERE key=?').bind(key).run());
  }
}

async function revokeSession(token, env) {
  if (!token || !env.DB) return;
  await env.DB.prepare('DELETE FROM meta WHERE key=?').bind(SESSION_PREFIX + await sha256Hex(token)).run();
}

function safeDecodeURIComponent(value) {
  try { return decodeURIComponent(value); } catch (_) { return ''; }
}

function getCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return safeDecodeURIComponent(part.slice(idx + 1).trim());
  }
  return '';
}

function sessionCookie(token, request, maxAge) {
  const isHttps = request.url.startsWith('https:');
  const sameSite = isHttps ? 'SameSite=None; Secure' : 'SameSite=Lax';
  return 'nav_session=' + encodeURIComponent(token) + '; Path=/; HttpOnly; ' + sameSite + '; Max-Age=' + maxAge;
}

function getBearer(request) {
  const header = request.headers.get('Authorization') || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

// 默认保留 Cookie/Bearer 双通道；写接口传入 bearerOnly=true 时只接受 Bearer 会话
async function requireAuth(request, env, bearerOnly) {
  if (!bearerOnly) {
    const cookieToken = getCookie(request, 'nav_session');
    if (await verifySession(cookieToken, env)) return true;
  }
  return verifySession(getBearer(request), env);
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

async function getState(env) {
  const settingsRows = await env.DB.prepare('SELECT key, value FROM settings').all();
  const settings = {};
  for (const row of settingsRows.results || []) {
    try { settings[row.key] = JSON.parse(row.value); } catch (_) { settings[row.key] = row.value; }
  }
  const cardRows = await env.DB.prepare('SELECT * FROM cards ORDER BY sort_order ASC').all();
  const hotRows = await env.DB.prepare('SELECT * FROM hot_search ORDER BY sort_order ASC').all();
  const metaRows = await env.DB.prepare("SELECT key, value FROM meta WHERE key='updated_at'").all();
  return {
    version: settings.version == null ? 1 : settings.version,
    engine: settings.engine || 'baidu',
    wallpaper: settings.wallpaper || { style: 'hill', blur: 0, dim: 0.1 },
    anniversary: settings.anniversary || { title: '纪念日', date: '2020-05-20' },
    weather: settings.weather || {},
    categories: settings.categories || [{ id: 'home', name: '主页' }],
    hotSearch: (hotRows.results || []).map(r => ({ title: r.title, url: r.url })),
    cards: (cardRows.results || []).map(rowToCard),
    updatedAt: Number((metaRows.results || [])[0]?.value || 0)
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

  if (path === '/api/login' && method === 'POST') {
    if (!env.ADMIN_PASSWORD_HASH) {
      return json({ error: '服务端未配置 ADMIN_PASSWORD_HASH' }, 500, request, env);
    }
    const body = await readJson(request);
    if (typeof body.password !== 'string' || !body.password) {
      return json({ error: '缺少密码' }, 400, request, env);
    }
    const valid = await verifyPassword(body.password, env.ADMIN_PASSWORD_HASH);
    if (!valid) return json({ error: '密码错误' }, 401, request, env);
    const { token, exp } = await createSession(env);
    return json({ ok: true, expiresAt: exp, token }, 200, request, env, {
      'Set-Cookie': sessionCookie(token, request, SESSION_MAX_AGE)
    });
  }

  if (path === '/api/logout' && method === 'POST') {
    // 仅登出保留 Cookie 通道：无论 Cookie 还是 Bearer 登录，都要吊销服务端会话
    await revokeSession(getCookie(request, 'nav_session'), env);
    await revokeSession(getBearer(request), env);
    return json({ ok: true }, 200, request, env, {
      'Set-Cookie': sessionCookie('', request, 0)
    });
  }

  // 除 GET 只读与 logout 外，所有写接口只接受 Bearer 会话
  const bearerOnly = isWrite && path !== '/api/logout';
  if (!(await requireAuth(request, env, bearerOnly))) {
    return json({ error: '未登录或登录已过期' }, 401, request, env);
  }

  if (path === '/api/state' && method === 'GET') {
    return json(await getState(env), 200, request, env);
  }

  if (path === '/api/state' && method === 'PUT') {
    const body = await readJson(request);
    const cards = validateCards(body.cards === undefined ? [] : body.cards);
    const hotSearch = validateHotItems(body.hotSearch === undefined ? [] : body.hotSearch);
    const now = Date.now();
    return json(await replaceState(env, { ...body, cards, hotSearch }, now), 200, request, env);
  }

  if (path === '/api/export' && method === 'GET') {
    return json(await getState(env), 200, request, env);
  }

  if (path === '/api/settings' && method === 'PUT') {
    const body = await readJson(request);
    const pairs = body.key ? [[String(body.key), body.value]] : Object.entries(body);
    const validPairs = pairs.filter(([key]) => SETTINGS_KEYS.includes(key));
    if (!validPairs.length) {
      return json({ error: '没有合法的 settings key' }, 400, request, env);
    }
    const now = Date.now();
    const statements = validPairs.map(([key, value]) =>
      env.DB.prepare('INSERT OR REPLACE INTO settings(key, value, updated_at) VALUES(?,?,?)')
        .bind(key, JSON.stringify(value), now));
    // 设置写入与 updated_at 在同一个 batch 内原子提交
    statements.push(touchUpdatedAt(env, now));
    await env.DB.batch(statements);
    return json({ ok: true }, 200, request, env);
  }

  if (path === '/api/hot' && method === 'POST') {
    const body = await readJson(request);
    const items = validateHotItems(body.items === undefined ? [] : body.items);
    const now = Date.now();
    const statements = [env.DB.prepare('DELETE FROM hot_search')];
    items.forEach((item, index) => {
      statements.push(env.DB.prepare('INSERT INTO hot_search(id, title, url, sort_order) VALUES(?,?,?,?)').bind(
        'hot-' + index + '-' + crypto.randomUUID().slice(0, 8),
        String(item.title || ''),
        String(item.url || ''),
        index
      ));
    });
    statements.push(touchUpdatedAt(env, now));
    await env.DB.batch(statements);
    return json({ ok: true }, 200, request, env);
  }

  if (path === '/api/cards/reorder' && method === 'PATCH') {
    const body = await readJson(request);
    const ids = Array.isArray(body.ids) ? body.ids : [];
    if (ids.length > MAX_CARDS) throw new HttpError(413, '卡片数量超过 ' + MAX_CARDS + ' 限制');
    const now = Date.now();
    const statements = ids.map((id, index) =>
      env.DB.prepare('UPDATE cards SET sort_order=?, updated_at=? WHERE id=?').bind(index, now, String(id))
    );
    statements.push(touchUpdatedAt(env, now));
    await env.DB.batch(statements);
    return json({ ok: true }, 200, request, env);
  }

  if (path === '/api/cards' && method === 'POST') {
    const body = validateCard(await readJson(request));
    const now = Date.now();
    const maxRow = await env.DB.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM cards').first();
    const countRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM cards').first();
    if (Number(countRow?.c ?? 0) >= MAX_CARDS) throw new HttpError(413, '卡片数量超过 ' + MAX_CARDS + ' 限制');
    const sortOrder = Number(maxRow?.m ?? -1) + 1;
    const card = { ...body, id: String(body.id || crypto.randomUUID()) };
    const statements = [
      env.DB.prepare(
        'INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
      ).bind(...cardToBindings(card, sortOrder, now)),
      touchUpdatedAt(env, now)
    ];
    await env.DB.batch(statements);
    return json({ ok: true, card: { ...card, sort_order: sortOrder } }, 201, request, env);
  }

  const cardMatch = path.match(/^\/api\/cards\/([^/]+)$/);
  if (cardMatch) {
    const id = safeDecodeURIComponent(cardMatch[1]);
    if (!id) return json({ error: '非法卡片 id' }, 400, request, env);
    if (method === 'PUT') {
      const body = validateCard(await readJson(request));
      const existing = await env.DB.prepare('SELECT * FROM cards WHERE id=?').bind(id).first();
      if (!existing) return json({ error: '卡片不存在' }, 404, request, env);
      const now = Date.now();
      const card = { ...rowToCard(existing), ...body, id, created_at: existing.created_at };
      const extra = Object.fromEntries(Object.entries(card).filter(([k]) => !CARD_BASE_KEYS.includes(k) && k !== 'created_at' && k !== 'updated_at'));
      const statements = [
        env.DB.prepare(
          'UPDATE cards SET category=?, type=?, title=?, subtitle=?, url=?, mark=?, color=?, cols=?, rows=?, extra_json=?, updated_at=? WHERE id=?'
        ).bind(
          String(card.category || 'home'), String(card.type || 'link'), String(card.title || ''),
          String(card.subtitle || ''), String(card.url || ''), String(card.mark || ''), String(card.color || ''),
          Number(card.cols) || 1, Number(card.rows) || 1,
          JSON.stringify(extra),
          now, id
        ),
        touchUpdatedAt(env, now)
      ];
      await env.DB.batch(statements);
      return json({ ok: true }, 200, request, env);
    }
    if (method === 'DELETE') {
      const now = Date.now();
      const statements = [
        env.DB.prepare('DELETE FROM cards WHERE id=?').bind(id),
        touchUpdatedAt(env, now)
      ];
      await env.DB.batch(statements);
      return json({ ok: true }, 200, request, env);
    }
  }

  return json({ error: 'Not found' }, 404, request, env);
}

export default {
  async fetch(request, env) {
    try {
      return await handleApi(request, env);
    } catch (error) {
      if (error instanceof HttpError) {
        return json({ error: error.message }, error.status, request, env);
      }
      // 主键冲突映射为 409；其他内部错误只返回固定文案，真实原因写入日志
      console.error('API 内部错误', error);
      const isConflict = error && (error.code === 'CONSTRAINT_EXCEPTION' || /UNIQUE constraint failed/i.test(String(error.message)));
      if (isConflict) return json({ error: '资源已存在' }, 409, request, env);
      return json({ error: '服务器内部错误' }, 500, request, env);
    }
  }
};
