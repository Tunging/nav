const SETTINGS_KEYS = ['engine', 'wallpaper', 'anniversary', 'weather', 'categories', 'version'];
const CARD_BASE_KEYS = ['id', 'category', 'type', 'title', 'subtitle', 'url', 'mark', 'color', 'cols', 'rows', 'sort_order'];
const SESSION_MAX_AGE = 7 * 24 * 60 * 60;

function corsHeaders(request, env) {
  const headers = { Vary: 'Origin' };
  const origin = request.headers.get('Origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (origin && allowed.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Credentials'] = 'true';
    headers['Access-Control-Allow-Methods'] = 'GET,POST,PUT,PATCH,DELETE,OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type';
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

async function readJson(request) {
  try {
    return await request.json();
  } catch (_) {
    throw new Error('请求体不是合法 JSON');
  }
}

function bytesToHex(bytes) {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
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

function b64urlDecode(text) {
  const padded = String(text).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}

async function verifyPassword(input, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [saltHex, hashHex] = stored.split(':');
  const salt = hexToBytes(saltHex);
  const passwordBytes = new TextEncoder().encode(String(input));
  const payload = new Uint8Array(salt.length + passwordBytes.length);
  payload.set(salt, 0);
  payload.set(passwordBytes, salt.length);
  const digest = await crypto.subtle.digest('SHA-256', payload);
  return timingSafeEqual(bytesToHex(new Uint8Array(digest)), hashHex.trim().toLowerCase());
}

async function signSession(exp, secret) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const payload = encoder.encode(String(exp));
  const signature = await crypto.subtle.sign('HMAC', key, payload);
  return b64urlEncode(payload) + '.' + b64urlEncode(new Uint8Array(signature));
}

async function verifySession(token, secret) {
  if (!token || !secret) return false;
  const parts = String(token).split('.');
  if (parts.length !== 2) return false;
  const exp = Number(new TextDecoder().decode(b64urlDecode(parts[0])));
  if (!Number.isFinite(exp) || Date.now() > exp) return false;
  const expected = await signSession(exp, secret);
  return timingSafeEqual(token, expected);
}

function getCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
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

async function requireAuth(request, env) {
  const cookieToken = getCookie(request, 'nav_session');
  const bearerToken = getBearer(request);
  return (await verifySession(cookieToken, env.SESSION_SECRET)) || (await verifySession(bearerToken, env.SESSION_SECRET));
}

function rowToCard(row) {
  let extra = {};
  try { extra = JSON.parse(row.extra_json || '{}'); } catch (_) { /* ignore */ }
  return {
    id: row.id,
    category: row.category,
    type: row.type,
    title: row.title,
    subtitle: row.subtitle,
    url: row.url,
    mark: row.mark,
    color: row.color,
    cols: row.cols,
    rows: row.rows,
    ...extra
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

async function replaceState(env, state) {
  const now = Date.now();
  const statements = [];
  for (const key of SETTINGS_KEYS) {
    const value = state[key] == null ? (key === 'version' ? 1 : '') : state[key];
    statements.push(env.DB.prepare('INSERT OR REPLACE INTO settings(key, value, updated_at) VALUES(?, ?, ?)').bind(key, JSON.stringify(value), now));
  }
  statements.push(env.DB.prepare('DELETE FROM cards'));
  (Array.isArray(state.cards) ? state.cards : []).forEach((card, index) => {
    statements.push(env.DB.prepare(
      'INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
    ).bind(...cardToBindings(card, index, now)));
  });
  statements.push(env.DB.prepare('DELETE FROM hot_search'));
  (Array.isArray(state.hotSearch) ? state.hotSearch : []).forEach((item, index) => {
    statements.push(env.DB.prepare('INSERT INTO hot_search(id, title, url, sort_order) VALUES(?,?,?,?)').bind(
      'hot-' + index + '-' + crypto.randomUUID().slice(0, 8),
      String(item.title || ''),
      String(item.url || ''),
      index
    ));
  });
  statements.push(env.DB.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES('updated_at', ?)").bind(String(now)));
  await env.DB.batch(statements);
  return { ok: true, updatedAt: now };
}

async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (method === 'OPTIONS') return json(null, 204, request, env);

  if (path === '/api/health' && method === 'GET') {
    return json({ ok: true, time: Date.now() }, 200, request, env);
  }

  if (path === '/api/login' && method === 'POST') {
    if (!env.ADMIN_PASSWORD_HASH || !env.SESSION_SECRET) {
      return json({ error: '服务端未配置 ADMIN_PASSWORD_HASH / SESSION_SECRET' }, 500, request, env);
    }
    const body = await readJson(request);
    const valid = await verifyPassword(body.password, env.ADMIN_PASSWORD_HASH);
    if (!valid) return json({ error: '密码错误' }, 401, request, env);
    const exp = Date.now() + SESSION_MAX_AGE * 1000;
    const token = await signSession(exp, env.SESSION_SECRET);
    return json({ ok: true, expiresAt: exp, token }, 200, request, env, {
      'Set-Cookie': sessionCookie(token, request, SESSION_MAX_AGE)
    });
  }

  if (path === '/api/logout' && method === 'POST') {
    return json({ ok: true }, 200, request, env, { 'Set-Cookie': sessionCookie('', request, 0) });
  }

  if (!(await requireAuth(request, env))) {
    return json({ error: '未登录或登录已过期' }, 401, request, env);
  }

  if (path === '/api/state' && method === 'GET') {
    return json(await getState(env), 200, request, env);
  }

  if (path === '/api/state' && method === 'PUT') {
    const body = await readJson(request);
    return json(await replaceState(env, body), 200, request, env);
  }

  if (path === '/api/export' && method === 'GET') {
    return json(await getState(env), 200, request, env);
  }

  if (path === '/api/settings' && method === 'PUT') {
    const body = await readJson(request);
    const pairs = body && typeof body === 'object' && !Array.isArray(body) && body.key
      ? [[String(body.key), body.value]]
      : Object.entries(body || {});
    const now = Date.now();
    for (const [key, value] of pairs) {
      if (!SETTINGS_KEYS.includes(key)) continue;
      await env.DB.prepare('INSERT OR REPLACE INTO settings(key, value, updated_at) VALUES(?,?,?)')
        .bind(key, JSON.stringify(value), now).run();
    }
    await env.DB.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES('updated_at', ?)").bind(String(now)).run();
    return json({ ok: true }, 200, request, env);
  }

  if (path === '/api/hot' && method === 'POST') {
    const body = await readJson(request);
    const items = Array.isArray(body.items) ? body.items : [];
    const statements = [env.DB.prepare('DELETE FROM hot_search')];
    items.forEach((item, index) => {
      statements.push(env.DB.prepare('INSERT INTO hot_search(id, title, url, sort_order) VALUES(?,?,?,?)').bind(
        'hot-' + index + '-' + crypto.randomUUID().slice(0, 8),
        String(item.title || ''),
        String(item.url || ''),
        index
      ));
    });
    await env.DB.batch(statements);
    return json({ ok: true }, 200, request, env);
  }

  if (path === '/api/cards/reorder' && method === 'PATCH') {
    const body = await readJson(request);
    const ids = Array.isArray(body.ids) ? body.ids : [];
    const now = Date.now();
    const statements = ids.map((id, index) =>
      env.DB.prepare('UPDATE cards SET sort_order=?, updated_at=? WHERE id=?').bind(index, now, String(id))
    );
    if (statements.length) await env.DB.batch(statements);
    return json({ ok: true }, 200, request, env);
  }

  if (path === '/api/cards' && method === 'POST') {
    const body = await readJson(request);
    const now = Date.now();
    const maxRow = await env.DB.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM cards').first();
    const sortOrder = Number(maxRow?.m ?? -1) + 1;
    const card = { ...body, id: String(body.id || crypto.randomUUID()) };
    await env.DB.prepare(
      'INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
    ).bind(...cardToBindings(card, sortOrder, now)).run();
    return json({ ok: true, card: { ...card, sort_order: sortOrder } }, 201, request, env);
  }

  const cardMatch = path.match(/^\/api\/cards\/([^/]+)$/);
  if (cardMatch) {
    const id = decodeURIComponent(cardMatch[1]);
    if (method === 'PUT') {
      const body = await readJson(request);
      const existing = await env.DB.prepare('SELECT * FROM cards WHERE id=?').bind(id).first();
      if (!existing) return json({ error: '卡片不存在' }, 404, request, env);
      const now = Date.now();
      const card = { ...rowToCard(existing), ...body, id, created_at: existing.created_at };
      await env.DB.prepare(
        'UPDATE cards SET category=?, type=?, title=?, subtitle=?, url=?, mark=?, color=?, cols=?, rows=?, extra_json=?, updated_at=? WHERE id=?'
      ).bind(
        String(card.category || 'home'), String(card.type || 'link'), String(card.title || ''),
        String(card.subtitle || ''), String(card.url || ''), String(card.mark || ''), String(card.color || ''),
        Number(card.cols) || 1, Number(card.rows) || 1,
        JSON.stringify(Object.fromEntries(Object.entries(card).filter(([k]) => !CARD_BASE_KEYS.includes(k) && k !== 'created_at' && k !== 'updated_at'))),
        now, id
      ).run();
      return json({ ok: true }, 200, request, env);
    }
    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM cards WHERE id=?').bind(id).run();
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
      return json({ error: error.message || '服务器内部错误' }, 500, request, env);
    }
  }
};
