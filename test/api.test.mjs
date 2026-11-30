import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import worker from '../worker/index.js';

// ===== 内存 D1 mock =====
// 只实现 Worker 实际用到的 SQL 子集；零 npm 依赖，且可记录 batch 内容用于原子性断言。
const PRIMARY_KEY = { cards: 'id', settings: 'key', hot_search: 'id', meta: 'key' };

function normalizeSql(sql) {
  return String(sql).replace(/\s+/g, ' ').trim();
}

function cloneTables(tables) {
  const snapshot = {};
  for (const [name, map] of Object.entries(tables)) {
    snapshot[name] = new Map([...map].map(([key, row]) => [key, { ...row }]));
  }
  return snapshot;
}

function restoreTables(tables, snapshot) {
  for (const [name, rows] of Object.entries(snapshot)) {
    const map = tables[name];
    map.clear();
    for (const [key, row] of rows) map.set(key, { ...row });
  }
}

// SQL 中的 ? 取绑定参数；同时支持裸字符串字面量（如 'updated_at'）和数字
function readToken(token, params, cursor) {
  const text = String(token).trim();
  if (text === '?') return params[cursor.i++];
  if (/^'[^']*'$/.test(text)) return text.slice(1, -1).replace(/''/g, "'");
  if (/^-?\d+(?:\.\d+)?$/.test(text)) return Number(text);
  throw new Error(`mock D1 不支持的 SQL 字面量: ${token}`);
}

function parseComparison(clause) {
  const matched = String(clause).trim().match(/^(\w+)\s*(=|LIKE)\s*(.+)$/i);
  if (!matched) throw new Error(`mock D1 不支持的 WHERE: ${clause}`);
  return { column: matched[1], op: matched[2].toUpperCase(), value: matched[3] };
}

function matchRow(row, column, expected, op) {
  if (op === 'LIKE') {
    // 仅支持 % 通配符，足够覆盖 session:% 的扫描
    const escaped = String(expected)
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/%/g, '.*');
    return new RegExp(`^${escaped}$`).test(String(row[column]));
  }
  return String(row[column]) === String(expected);
}

class Statement {
  constructor(db, sql) {
    this.db = db;
    this.sql = normalizeSql(sql);
    this.params = [];
  }

  bind(...params) {
    this.params = params;
    return this;
  }

  async run() {
    return this._execute();
  }

  async all() {
    return { results: this._execute().rows, success: true };
  }

  async first() {
    return this._execute().rows[0] ?? null;
  }

  _execute() {
    const sql = this.sql;
    const tables = this.db.tables;

    // INSERT / INSERT OR REPLACE：普通 INSERT 遇主键重复时抛出 D1 风格错误
    const insert = sql.match(/^(INSERT(?:\s+OR\s+REPLACE)?)\s+INTO\s+(\w+)\s*\(([^)]+)\)\s+VALUES\s*\(([^)]+)\)$/i);
    if (insert) {
      const mode = insert[1].toUpperCase();
      const name = insert[2];
      const map = tables[name];
      if (!map) throw new Error(`mock D1 未知表: ${name}`);
      const columns = insert[3].split(',').map(part => part.trim());
      const cursor = { i: 0 };
      const values = insert[4].split(',').map(part => readToken(part, this.params, cursor));
      const row = Object.fromEntries(columns.map((column, index) => [column, values[index]]));
      const pk = PRIMARY_KEY[name];
      const key = String(row[pk]);
      if (mode === 'INSERT' && map.has(key)) {
        const error = new Error(`UNIQUE constraint failed: ${name}.${pk}`);
        error.code = 'CONSTRAINT_EXCEPTION';
        throw error;
      }
      map.set(key, row);
      return { rows: [], success: true };
    }

    // SELECT：支持聚合别名、投影列、WHERE 与 ORDER BY
    const select = sql.match(/^SELECT\s+(.+?)\s+FROM\s+(\w+)(?:\s+WHERE\s+(.+?))?(?:\s+ORDER BY\s+(.+?))?$/i);
    if (select) {
      const fieldsText = select[1];
      const map = tables[select[2]];
      if (!map) throw new Error(`mock D1 未知表: ${select[2]}`);
      let rows = [...map.values()];

      if (select[3]) {
        const where = parseComparison(select[3]);
        const value = readToken(where.value, this.params, { i: 0 });
        rows = rows.filter(row => matchRow(row, where.column, value, where.op));
      }
      if (select[4]) {
        const order = select[4].trim().match(/^(\w+)\s+(ASC|DESC)$/i);
        if (!order) throw new Error(`mock D1 不支持的 ORDER BY: ${select[4]}`);
        const column = order[1];
        const factor = order[2].toUpperCase() === 'DESC' ? -1 : 1;
        rows.sort((a, b) => {
          const left = a[column];
          const right = b[column];
          const compared = typeof left === 'number' && typeof right === 'number'
            ? left - right
            : String(left).localeCompare(String(right));
          return compared * factor;
        });
      }

      // 两个聚合查询用于卡片新增时计算 sort_order
      if (/^COALESCE\(\s*MAX\(sort_order\)\s*,\s*-1\s*\)\s+AS\s+m$/i.test(fieldsText)) {
        const max = rows.reduce((result, row) => Math.max(result, Number(row.sort_order)), -Infinity);
        return { rows: [{ m: rows.length ? max : -1 }], success: true };
      }
      if (/^COUNT\(\*\)\s+AS\s+c$/i.test(fieldsText)) {
        return { rows: [{ c: rows.length }], success: true };
      }

      const fields = fieldsText.trim() === '*' ? null : fieldsText.split(',').map(part => part.trim());
      const projected = rows.map(row => fields
        ? Object.fromEntries(fields.map(field => [field, row[field]]))
        : { ...row });
      return { rows: projected, success: true };
    }

    // DELETE：带 WHERE 时按条件删除，否则清空表
    const remove = sql.match(/^DELETE\s+FROM\s+(\w+)(?:\s+WHERE\s+(.+))?$/i);
    if (remove) {
      const map = tables[remove[1]];
      if (!map) throw new Error(`mock D1 未知表: ${remove[1]}`);
      if (!remove[2]) {
        map.clear();
      } else {
        const where = parseComparison(remove[2]);
        const value = readToken(where.value, this.params, { i: 0 });
        for (const [key, row] of [...map]) {
          if (matchRow(row, where.column, value, where.op)) map.delete(key);
        }
      }
      return { rows: [], success: true };
    }

    // UPDATE：SET 赋值 + WHERE 条件
    const update = sql.match(/^UPDATE\s+(\w+)\s+SET\s+(.+?)\s+WHERE\s+(.+)$/i);
    if (update) {
      const map = tables[update[1]];
      if (!map) throw new Error(`mock D1 未知表: ${update[1]}`);
      const cursor = { i: 0 };
      const assignments = update[2].split(',').map(part => {
        const matched = part.trim().match(/^(\w+)\s*=\s*(.+)$/);
        if (!matched) throw new Error(`mock D1 不支持的 SET: ${part}`);
        return [matched[1], readToken(matched[2], this.params, cursor)];
      });
      const where = parseComparison(update[3]);
      const expected = readToken(where.value, this.params, cursor);
      let changes = 0;
      for (const row of map.values()) {
        if (!matchRow(row, where.column, expected, where.op)) continue;
        for (const [column, value] of assignments) row[column] = value;
        changes += 1;
      }
      return { rows: [], success: true, changes };
    }

    throw new Error(`mock D1 不支持的 SQL: ${sql}`);
  }
}

class D1Mock {
  constructor() {
    // 覆盖 Worker 使用的四张表
    this.tables = {
      cards: new Map(),
      settings: new Map(),
      hot_search: new Map(),
      meta: new Map()
    };
    this.batches = [];
  }

  prepare(sql) {
    return new Statement(this, sql);
  }

  // batch 视为事务：任一句失败则回滚，并记录每次提交的语句供断言
  async batch(statements) {
    const snapshot = cloneTables(this.tables);
    this.batches.push(statements.map(statement => ({
      sql: normalizeSql(statement.sql),
      params: [...statement.params]
    })));
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      return results;
    } catch (error) {
      restoreTables(this.tables, snapshot);
      throw error;
    }
  }

  get lastBatch() {
    return this.batches.at(-1) || [];
  }

  seed(name, row) {
    this.tables[name].set(String(row[PRIMARY_KEY[name]]), { ...row });
  }

  get(name, key) {
    return this.tables[name].get(String(key)) || null;
  }

  meta(key) {
    return this.get('meta', key);
  }

  updatedAt() {
    return Number(this.meta('updated_at')?.value || 0);
  }
}

// ===== 测试辅助 =====
const ORIGIN = 'https://nav.example';
const TEST_PASSWORD = crypto.randomBytes(16).toString('hex'); // 仅用于本次测试的随机口令

function pbkdf2Hash(password, iterations = 150000) {
  const salt = crypto.randomBytes(16);
  const digest = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  return `pbkdf2$${iterations}$${salt.toString('hex')}$${digest.toString('hex')}`;
}

function legacyHash(password) {
  const salt = crypto.randomBytes(16);
  const digest = crypto.createHash('sha256').update(Buffer.concat([salt, Buffer.from(password)])).digest('hex');
  return `${salt.toString('hex')}:${digest}`;
}

const HASH_PBKDF2 = pbkdf2Hash(TEST_PASSWORD);
const HASH_LEGACY = legacyHash(TEST_PASSWORD);

function sessionKey(token) {
  return 'session:' + crypto.createHash('sha256').update(String(token)).digest('hex');
}

function makeEnv(options = {}) {
  return {
    DB: new D1Mock(),
    ADMIN_PASSWORD_HASH: options.passwordHash ?? HASH_PBKDF2,
    ALLOWED_ORIGINS: options.allowedOrigins ?? ORIGIN
  };
}

function assertNoStore(response) {
  assert.equal(response.headers.get('Cache-Control'), 'no-store', '所有响应都必须带 no-store');
}

async function api(env, path, options = {}) {
  const {
    method = 'GET',
    body,
    rawBody,
    headers = {},
    token,
    cookie
  } = options;
  const finalHeaders = { ...headers };
  const hasContentType = Object.keys(finalHeaders).some(name => name.toLowerCase() === 'content-type');
  if ((body !== undefined || rawBody !== undefined) && !hasContentType) {
    finalHeaders['Content-Type'] = 'application/json';
  }
  if (token) finalHeaders.Authorization = `Bearer ${token}`;
  if (cookie) finalHeaders.Cookie = `nav_session=${encodeURIComponent(cookie)}`;

  const payload = rawBody !== undefined ? rawBody : (body === undefined ? undefined : JSON.stringify(body));
  const request = new Request(`https://api.example${path}`, {
    method,
    headers: finalHeaders,
    body: payload
  });
  const response = await worker.fetch(request, env);
  assertNoStore(response); // 每条接口断言同时验证 no-store 契约
  const text = await response.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* 204 或非 JSON 响应保留原文 */ }
  return { response, status: response.status, data };
}

function login(env, password = TEST_PASSWORD, options = {}) {
  return api(env, '/api/login', { method: 'POST', body: { password }, ...options });
}

// 用可控时钟断言每次写操作都刷新了 updated_at
function useFakeClock(t, start = 1_700_000_000_000) {
  const originalNow = Date.now;
  let now = start;
  Date.now = () => now;
  t.after(() => { Date.now = originalNow; });
  return {
    get value() { return now; },
    advance(ms) { now += ms; }
  };
}

// 让匹配指定 SQL 的某个 D1 方法抛错，模拟数据库故障
function failD1(db, method, sqlFragment) {
  const originalPrepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    const statement = originalPrepare(sql);
    if (String(sql).includes(sqlFragment)) {
      statement[method] = async () => { throw new Error(`模拟 D1 ${method} 故障`); };
    }
    return statement;
  };
}

function silenceErrorLogs(t) {
  const originalError = console.error;
  console.error = () => {};
  t.after(() => { console.error = originalError; });
}

// ===== 契约测试 =====

test('health 接口返回 ok/time 且所有响应带 no-store', async () => {
  const env = makeEnv();
  const { status, data } = await api(env, '/api/health');
  assert.equal(status, 200);
  assert.equal(data.ok, true);
  assert.equal(typeof data.time, 'number');
  assert.ok(data.time > 0);
});

test('OPTIONS 预检无需认证直接 204，无 Origin 的非浏览器写请求放行，登出后会话失效', async () => {
  const env = makeEnv();
  const preflight = await api(env, '/api/state', { method: 'OPTIONS', headers: { Origin: ORIGIN } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.data, '');

  const logged = await login(env); // 刻意不带 Origin
  assert.equal(logged.status, 200);
  const token = logged.data.token;
  assert.ok(env.DB.meta(sessionKey(token)), '会话应按 token 哈希入库');

  const loggedOut = await api(env, '/api/logout', { method: 'POST', token }); // 同样不带 Origin
  assert.equal(loggedOut.status, 200);
  assert.equal(env.DB.meta(sessionKey(token)), null, '登出应吊销服务端会话');
  const afterLogout = await api(env, '/api/settings', {
    method: 'PUT', body: { key: 'engine', value: 'bing' }, token
  });
  assert.equal(afterLogout.status, 401, '吊销后的 token 不能继续写');
});

test('PBKDF2 新格式登录成功：返回 token/Cookie，库中只保存 token 哈希', async () => {
  const env = makeEnv({ passwordHash: HASH_PBKDF2 });
  const before = Date.now();
  const { status, data, response } = await login(env);
  const after = Date.now();
  assert.equal(status, 200);
  assert.equal(data.ok, true);
  assert.equal(typeof data.token, 'string');
  assert.ok(data.token.length >= 32);
  assert.ok(data.expiresAt >= before + 24 * 60 * 60 * 1000);
  assert.ok(data.expiresAt <= after + 24 * 60 * 60 * 1000);

  const cookie = response.headers.get('Set-Cookie') || '';
  assert.match(cookie, /^nav_session=/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=None/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /Max-Age=86400/);

  const stored = env.DB.meta(sessionKey(data.token));
  assert.ok(stored, '会话应写入 meta 表 session:<sha256(token)>');
  assert.deepEqual(JSON.parse(stored.value), { exp: data.expiresAt });
  assert.equal(JSON.stringify([...env.DB.tables.meta.values()]).includes(data.token), false, '明文 token 不得入库');
});

test('旧版 salt:sha256 格式密码哈希仍可登录', async () => {
  const env = makeEnv({ passwordHash: HASH_LEGACY });
  const { status, data } = await login(env);
  assert.equal(status, 200);
  assert.equal(data.ok, true);
  assert.equal(typeof data.token, 'string');
});

test('密码错误返回 401 且不创建会话', async () => {
  const env = makeEnv({ passwordHash: HASH_PBKDF2 });
  const { status, data } = await login(env, 'wrong-password');
  assert.equal(status, 401);
  assert.equal(data.error, '密码错误');
  assert.equal(env.DB.tables.meta.size, 0);
});

test('写请求的 Origin 不在 ALLOWED_ORIGINS 时返回 403', async () => {
  const env = makeEnv();
  const { status, data } = await login(env, TEST_PASSWORD, { headers: { Origin: 'https://evil.example' } });
  assert.equal(status, 403);
  assert.match(data.error, /Origin/);
  assert.equal(env.DB.tables.meta.size, 0, '被拒绝的写请求不应创建会话');
});

test('写请求带 Sec-Fetch-Site: cross-site 时返回 403，即使 Origin 在白名单内', async () => {
  const env = makeEnv();
  const denied = await login(env, TEST_PASSWORD, {
    headers: { Origin: ORIGIN, 'Sec-Fetch-Site': 'cross-site' }
  });
  assert.equal(denied.status, 403);
  assert.match(denied.data.error, /跨站/);

  const allowed = await login(env, TEST_PASSWORD, {
    headers: { Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin' }
  });
  assert.equal(allowed.status, 200, '同源写请求应正常通过');
});

test('Content-Type 非 application/json 返回 400，带 charset 的合法类型放行', async () => {
  const env = makeEnv();
  const bad = await api(env, '/api/login', {
    method: 'POST',
    rawBody: JSON.stringify({ password: TEST_PASSWORD }),
    headers: { 'Content-Type': 'text/plain' }
  });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Content-Type/);

  const good = await api(env, '/api/login', {
    method: 'POST',
    rawBody: JSON.stringify({ password: TEST_PASSWORD }),
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
  assert.equal(good.status, 200);
});

test('JSON 数组等非对象 body 返回 400', async () => {
  const env = makeEnv();
  const { data } = await login(env);
  const result = await api(env, '/api/settings', {
    method: 'PUT', rawBody: '[]', token: data.token
  });
  assert.equal(result.status, 400);
  assert.match(result.data.error, /JSON 对象/);
});

test('Cookie-only 写请求返回 401，Bearer 写成功；GET 只读仍可用 Cookie', async () => {
  const env = makeEnv();
  const { data } = await login(env);
  const token = data.token;

  const cookieWrite = await api(env, '/api/settings', {
    method: 'PUT', body: { key: 'engine', value: 'bing' }, cookie: token
  });
  assert.equal(cookieWrite.status, 401);
  assert.match(cookieWrite.data.error, /未登录/);

  const cookieRead = await api(env, '/api/state', { cookie: token });
  assert.equal(cookieRead.status, 200, 'GET 只读接口允许 Cookie 会话');

  const bearerWrite = await api(env, '/api/settings', {
    method: 'PUT', body: { key: 'engine', value: 'bing' }, token
  });
  assert.equal(bearerWrite.status, 200);
  assert.deepEqual(JSON.parse(env.DB.get('settings', 'engine').value), 'bing');
});

test('settings 非法或空 key 返回 400', async () => {
  const env = makeEnv();
  const { data } = await login(env);
  for (const key of ['not_allowed', '', null]) {
    const result = await api(env, '/api/settings', {
      method: 'PUT', body: { key, value: 1 }, token: data.token
    });
    assert.equal(result.status, 400, `非法 key=${String(key)} 应被拒绝`);
    assert.match(result.data.error, /没有合法的 settings key/);
  }
  assert.equal(env.DB.batches.length, 0, '非法 key 不应触发任何写库批次');
});

test('settings 合法写入与 meta.updated_at 在同一个 batch 中提交', async (t) => {
  const clock = useFakeClock(t);
  const env = makeEnv();
  const { data } = await login(env);
  const result = await api(env, '/api/settings', {
    method: 'PUT', body: { key: 'engine', value: 'bing' }, token: data.token
  });
  assert.equal(result.status, 200);
  assert.deepEqual(JSON.parse(env.DB.get('settings', 'engine').value), 'bing');
  assert.equal(env.DB.get('settings', 'engine').updated_at, clock.value);
  assert.equal(env.DB.updatedAt(), clock.value);

  const batch = env.DB.lastBatch;
  assert.equal(batch.length, 2, '设置写入和 updated_at 必须同批');
  assert.equal(batch[0].sql, 'INSERT OR REPLACE INTO settings(key, value, updated_at) VALUES(?,?,?)');
  assert.deepEqual(batch[0].params.slice(0, 3), ['engine', '"bing"', clock.value]);
  assert.equal(batch[1].sql, "INSERT OR REPLACE INTO meta(key, value) VALUES('updated_at', ?)");
  assert.deepEqual(batch[1].params, [String(clock.value)]);
});

test('extra_json 中的 url/id/title 不能覆盖卡片规范列', async () => {
  const env = makeEnv();
  const { data } = await login(env);
  env.DB.seed('cards', {
    id: 'card-1',
    category: 'home',
    type: 'link',
    title: '规范标题',
    subtitle: '规范副标题',
    url: 'https://good.example/',
    mark: '',
    color: '',
    cols: 1,
    rows: 1,
    sort_order: 0,
    extra_json: JSON.stringify({
      id: 'hacked',
      url: 'https://evil.example/',
      title: '注入标题',
      badge: 'ok'
    }),
    created_at: 1,
    updated_at: 1
  });

  const state = await api(env, '/api/state', { token: data.token });
  assert.equal(state.status, 200);
  assert.equal(state.data.cards.length, 1);
  assert.equal(state.data.cards[0].id, 'card-1');
  assert.equal(state.data.cards[0].url, 'https://good.example/');
  assert.equal(state.data.cards[0].title, '规范标题');
  assert.equal(state.data.cards[0].badge, 'ok', '非规范字段仍应保留');
});

test('过期会话写请求返回 401，并从 meta 表删除该行', async () => {
  const env = makeEnv();
  const token = 'expired-token';
  env.DB.seed('meta', {
    key: sessionKey(token),
    value: JSON.stringify({ exp: Date.now() - 1000 })
  });
  const result = await api(env, '/api/settings', {
    method: 'PUT', body: { key: 'engine', value: 'bing' }, token
  });
  assert.equal(result.status, 401);
  assert.match(result.data.error, /未登录/);
  assert.equal(env.DB.meta(sessionKey(token)), null, '校验时发现过期应立即删除');
});

test('登录时批量清理过期/畸形会话，但保留未过期会话', async () => {
  const env = makeEnv();
  const expired = 'expired-token';
  const malformed = 'malformed-token';
  const valid = 'valid-token';
  env.DB.seed('meta', { key: sessionKey(expired), value: JSON.stringify({ exp: Date.now() - 1000 }) });
  env.DB.seed('meta', { key: sessionKey(malformed), value: 'not-json' });
  env.DB.seed('meta', { key: sessionKey(valid), value: JSON.stringify({ exp: Date.now() + 3600_000 }) });

  const { status, data } = await login(env);
  assert.equal(status, 200);
  assert.equal(env.DB.meta(sessionKey(expired)), null);
  assert.equal(env.DB.meta(sessionKey(malformed)), null);
  assert.ok(env.DB.meta(sessionKey(valid)), '未过期会话不能被误删');
  assert.ok(env.DB.meta(sessionKey(data.token)), '新会话应保留');
});

test('D1 first() 抛错时 /api/state 返回 503 而非 401，且不清空有效会话', async (t) => {
  silenceErrorLogs(t);
  const env = makeEnv();
  const { data } = await login(env);
  const token = data.token;
  assert.ok(env.DB.meta(sessionKey(token)), '前置条件：会话已写入');

  failD1(env.DB, 'first', 'SELECT value FROM meta WHERE key=?');
  const result = await api(env, '/api/state', { token });
  assert.equal(result.status, 503);
  assert.match(result.data.error, /数据库暂时不可用/);
  assert.equal(result.response.headers.get('Content-Type'), 'application/json; charset=utf-8');
  assertNoStore(result.response);
  assert.ok(env.DB.meta(sessionKey(token)), '数据库故障不应删除有效会话');
});

test('D1 正常但会话不存在、已过期或畸形时仍返回 401', async () => {
  const env = makeEnv();
  const missing = await api(env, '/api/state', { token: 'unknown-token' });
  assert.equal(missing.status, 401, '无匹配行必须按未登录处理');
  assert.match(missing.data.error, /未登录或登录已过期/);

  const expired = 'expired-token';
  env.DB.seed('meta', {
    key: sessionKey(expired),
    value: JSON.stringify({ exp: Date.now() - 1000 })
  });
  const expiredResult = await api(env, '/api/state', { token: expired });
  assert.equal(expiredResult.status, 401, '已过期会话必须按未登录处理');
  assert.equal(env.DB.meta(sessionKey(expired)), null);

  const malformed = 'malformed-token';
  env.DB.seed('meta', { key: sessionKey(malformed), value: 'not-json' });
  const malformedResult = await api(env, '/api/state', { token: malformed });
  assert.equal(malformedResult.status, 401, '畸形记录必须按未登录处理');
  assert.equal(env.DB.meta(sessionKey(malformed)), null);
});

test('过期会话清理 run() 抛错时返回 503，而不是 401', async (t) => {
  silenceErrorLogs(t);
  const env = makeEnv();
  const token = 'expired-token';
  env.DB.seed('meta', {
    key: sessionKey(token),
    value: JSON.stringify({ exp: Date.now() - 1000 })
  });
  failD1(env.DB, 'run', 'DELETE FROM meta WHERE key=?');

  const result = await api(env, '/api/state', { token });
  assert.equal(result.status, 503);
  assert.match(result.data.error, /数据库暂时不可用/);
});

test('登录时扫描过期会话 all() 抛错时返回 503，不降级为 500', async (t) => {
  silenceErrorLogs(t);
  const env = makeEnv();
  failD1(env.DB, 'all', 'SELECT key, value FROM meta WHERE key LIKE ?');

  const result = await login(env);
  assert.equal(result.status, 503);
  assert.match(result.data.error, /数据库暂时不可用/);
});

test('卡片新增/更新/删除都会刷新 meta.updated_at', async (t) => {
  const clock = useFakeClock(t);
  const env = makeEnv();
  const { data } = await login(env);
  const token = data.token;

  const created = await api(env, '/api/cards', {
    method: 'POST', body: { id: 'c1', title: '旧标题', url: 'https://a.example/' }, token
  });
  assert.equal(created.status, 201);
  assert.equal(env.DB.updatedAt(), clock.value);
  assert.equal(env.DB.get('cards', 'c1').title, '旧标题');

  clock.advance(1000);
  const updated = await api(env, '/api/cards/c1', {
    method: 'PUT', body: { title: '新标题', url: 'https://b.example/' }, token
  });
  assert.equal(updated.status, 200);
  assert.equal(env.DB.updatedAt(), clock.value);
  assert.equal(env.DB.get('cards', 'c1').title, '新标题');
  assert.equal(env.DB.get('cards', 'c1').url, 'https://b.example/');

  clock.advance(1000);
  const deleted = await api(env, '/api/cards/c1', { method: 'DELETE', token });
  assert.equal(deleted.status, 200);
  assert.equal(env.DB.updatedAt(), clock.value);
  assert.equal(env.DB.get('cards', 'c1'), null);
});

test('请求体超过 1MB 返回 413（声明长度与实际长度均校验）', async () => {
  const env = makeEnv();
  const { data } = await login(env);
  const token = data.token;

  const declared = await api(env, '/api/settings', {
    method: 'PUT',
    body: { key: 'engine', value: 'tiny' },
    token,
    headers: { 'Content-Length': String(1024 * 1024 + 1) }
  });
  assert.equal(declared.status, 413);
  assert.match(declared.data.error, /1MB/);

  const oversized = await api(env, '/api/settings', {
    method: 'PUT',
    body: { key: 'engine', value: 'x'.repeat(1024 * 1024 + 10) },
    token
  });
  assert.equal(oversized.status, 413);
  assert.match(oversized.data.error, /1MB/);
  assert.equal(env.DB.get('settings', 'engine'), null, '超限请求不应写库');
});

test('重复卡片 id 触发主键冲突，返回 409', async (t) => {
  // Worker 会把主键冲突的真实原因写入日志；测试里临时静音以保持输出整洁
  const originalError = console.error;
  console.error = () => {};
  t.after(() => { console.error = originalError; });

  const env = makeEnv();
  const { data } = await login(env);
  const card = { id: 'dup-1', title: '卡片', url: 'https://a.example/' };
  const first = await api(env, '/api/cards', { method: 'POST', body: card, token: data.token });
  assert.equal(first.status, 201);
  const second = await api(env, '/api/cards', { method: 'POST', body: card, token: data.token });
  assert.equal(second.status, 409);
  assert.match(second.data.error, /资源已存在/);
  assert.equal(env.DB.get('cards', 'dup-1').title, '卡片', '冲突后原数据不变');
});

test('热搜更新与卡片排序写路径同样刷新 meta.updated_at', async (t) => {
  const clock = useFakeClock(t);
  const env = makeEnv();
  const { data } = await login(env);
  const token = data.token;

  for (const id of ['c1', 'c2']) {
    const created = await api(env, '/api/cards', {
      method: 'POST', body: { id, title: id, url: 'https://a.example/' }, token
    });
    assert.equal(created.status, 201);
  }

  clock.advance(1000);
  const hot = await api(env, '/api/hot', {
    method: 'POST', body: { items: [{ title: '热搜', url: 'https://b.example/' }] }, token
  });
  assert.equal(hot.status, 200);
  assert.equal(env.DB.updatedAt(), clock.value);
  assert.equal(env.DB.tables.hot_search.size, 1);

  clock.advance(1000);
  const reorder = await api(env, '/api/cards/reorder', {
    method: 'PATCH', body: { ids: ['c2', 'c1'] }, token
  });
  assert.equal(reorder.status, 200);
  assert.equal(env.DB.updatedAt(), clock.value);
  assert.equal(env.DB.get('cards', 'c2').sort_order, 0);
  assert.equal(env.DB.get('cards', 'c1').sort_order, 1);
});

test('state 整包 PUT 校验数量与 URL 协议，成功后 GET 可读取同步数据', async () => {
  const env = makeEnv();
  const { data } = await login(env);
  const token = data.token;

  const tooManyCards = await api(env, '/api/state', {
    method: 'PUT',
    body: { cards: Array.from({ length: 501 }, (_, i) => ({ id: `c${i}` })), hotSearch: [] },
    token
  });
  assert.equal(tooManyCards.status, 413);
  assert.match(tooManyCards.data.error, /500/);

  const tooManyHot = await api(env, '/api/state', {
    method: 'PUT',
    body: {
      cards: [],
      hotSearch: Array.from({ length: 101 }, (_, i) => ({ title: `h${i}`, url: 'https://a.example/' }))
    },
    token
  });
  assert.equal(tooManyHot.status, 413);
  assert.match(tooManyHot.data.error, /100/);

  const badCardUrl = await api(env, '/api/state', {
    method: 'PUT',
    body: { cards: [{ id: 'x', url: 'javascript:alert(1)' }], hotSearch: [] },
    token
  });
  assert.equal(badCardUrl.status, 400);
  assert.match(badCardUrl.data.error, /http\/https/);

  const badHotUrl = await api(env, '/api/state', {
    method: 'PUT',
    body: { cards: [], hotSearch: [{ title: 'h', url: 'ftp://example.test' }] },
    token
  });
  assert.equal(badHotUrl.status, 400);
  assert.match(badHotUrl.data.error, /http\/https/);

  const saved = await api(env, '/api/state', {
    method: 'PUT',
    body: {
      engine: 'google',
      cards: [{ id: 'c1', title: '卡片', url: 'https://a.example/' }],
      hotSearch: [{ title: '热搜', url: 'https://b.example/' }]
    },
    token
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.ok, true);

  const state = await api(env, '/api/state', { token });
  assert.equal(state.status, 200);
  assert.equal(state.data.engine, 'google');
  assert.equal(state.data.cards.length, 1);
  assert.equal(state.data.cards[0].url, 'https://a.example/');
  assert.equal(state.data.hotSearch.length, 1);
  assert.equal(state.data.hotSearch[0].title, '热搜');
  assert.equal(state.data.updatedAt, saved.data.updatedAt);
});
