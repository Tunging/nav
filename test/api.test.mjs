import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import worker from '../worker/index.js';

// ===== 内存 D1 mock =====
// 只实现 Worker 实际用到的 SQL 子集（插入 / 查询 / 删除）；零 npm 依赖，可记录 batch 内容用于原子性断言。
const PRIMARY_KEY = { cards: 'id', settings: 'key', hot_search: 'id', meta: 'key', clone_state: 'id' };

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

    // UPDATE ... SET ... WHERE ... [AND ...]：带 meta.changes 供乐观锁校验使用
    const update = sql.match(/^UPDATE\s+(\w+)\s+SET\s+(.+?)\s+WHERE\s+(.+)$/i);
    if (update) {
      const map = tables[update[1]];
      if (!map) throw new Error(`mock D1 未知表: ${update[1]}`);
      const cursor = { i: 0 };
      const setParts = update[2].split(',').map(part => part.trim());
      const setValues = {};
      for (const part of setParts) {
        const matched = part.match(/^(\w+)\s*=\s*(.+)$/);
        if (!matched) throw new Error(`mock D1 不支持的 SET: ${part}`);
        setValues[matched[1]] = readToken(matched[2], this.params, cursor);
      }
      const whereClauses = update[3].split(/\s+AND\s+/i).map(part => parseComparison(part));
      const conditions = whereClauses.map(where => ({
        ...where,
        value: readToken(where.value, this.params, cursor)
      }));
      let changes = 0;
      for (const [key, row] of [...map]) {
        if (!conditions.every(cond => matchRow(row, cond.column, cond.value, cond.op))) continue;
        map.set(key, { ...row, ...setValues });
        changes += 1;
      }
      return { rows: [], success: true, meta: { changes } };
    }

    // SELECT：支持投影列、WHERE 与 ORDER BY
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

    throw new Error(`mock D1 不支持的 SQL: ${sql}`);
  }
}

class D1Mock {
  constructor() {
    // 覆盖 Worker 使用的五张表
    this.tables = {
      cards: new Map(),
      settings: new Map(),
      hot_search: new Map(),
      meta: new Map(),
      clone_state: new Map()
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
const TEST_SESSION_SECRET = crypto.randomBytes(32).toString('base64url');
const SETTINGS_KEY_COUNT = 6; // worker/index.js 的 SETTINGS_KEYS 长度

// 默认 100000：Workers 运行时的 PBKDF2 迭代上限，生产环境只能用这个值
function pbkdf2Hash(password, iterations = 100000) {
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

function b64url(value) {
  return Buffer.from(value).toString('base64url');
}

function signSessionToken(payload, secret = TEST_SESSION_SECRET) {
  const body = b64url(JSON.stringify(payload));
  const signature = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return body + '.' + signature;
}

function makeEnv(options = {}) {
  return {
    DB: new D1Mock(),
    ADMIN_PASSWORD_HASH: options.passwordHash ?? HASH_PBKDF2,
    ALLOWED_ORIGINS: options.allowedOrigins ?? ORIGIN,
    SESSION_SECRET: options.sessionSecret === undefined ? TEST_SESSION_SECRET : options.sessionSecret
  };
}

function assertNoStore(response) {
  assert.equal(response.headers.get('Cache-Control'), 'no-store', '所有响应都必须带 no-store');
}

// 会话只在 Set-Cookie 里下发，这里取出来供后续请求带上（浏览器就是这么做的）
function sessionFrom(response) {
  const header = response.headers.get('Set-Cookie') || '';
  const matched = header.match(/^nav_session=([^;]*)/);
  return matched ? decodeURIComponent(matched[1]) : '';
}

async function api(env, path, options = {}) {
  const {
    method = 'GET',
    body,
    rawBody,
    headers = {},
    token
  } = options;
  const finalHeaders = { ...headers };
  const hasContentType = Object.keys(finalHeaders).some(name => name.toLowerCase() === 'content-type');
  if ((body !== undefined || rawBody !== undefined) && !hasContentType) {
    finalHeaders['Content-Type'] = 'application/json';
  }
  // token 参数就是会话 Cookie 的值：接口只认这一条通道
  if (token) finalHeaders.Cookie = `nav_session=${encodeURIComponent(token)}`;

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
  return api(env, '/api/login', { method: 'POST', body: { password }, ...options }).then(result => {
    // 把 Set-Cookie 里的会话值挂到返回值上，后续请求当 Cookie 用
    const token = sessionFrom(result.response);
    if (result.data && typeof result.data === 'object') result.data.token = token;
    return { ...result, token };
  });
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

test('OPTIONS 预检无需认证直接 204，无 Origin 的非浏览器写请求放行，登出清 Cookie 且不写 D1 会话', async () => {
  const env = makeEnv();
  const preflight = await api(env, '/api/state', { method: 'OPTIONS', headers: { Origin: ORIGIN } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.data, '');

  const logged = await login(env); // 刻意不带 Origin
  assert.equal(logged.status, 200);
  const token = logged.data.token;
  assert.equal(token.split('.').length, 2, '无状态会话应为 payload.signature 两段');
  assert.equal(env.DB.tables.meta.size, 0, '登录不得向 D1 写入会话行');

  const loggedOut = await api(env, '/api/logout', { method: 'POST', token }); // 同样不带 Origin
  assert.equal(loggedOut.status, 200);
  assert.match(loggedOut.response.headers.get('Set-Cookie') || '', /nav_session=;.*Max-Age=0/);
  assert.equal(env.DB.tables.meta.size, 0, '登出也不得写入 D1');
});

test('登录只用 HttpOnly Cookie 下发无状态签名会话（30 天），响应体里没有 token，D1 不写会话', async () => {
  const env = makeEnv({ passwordHash: HASH_PBKDF2 });
  const before = Date.now();
  const raw = await api(env, '/api/login', { method: 'POST', body: { password: TEST_PASSWORD } });
  const after = Date.now();
  assert.equal(raw.status, 200);
  assert.equal(raw.data.ok, true);
  assert.equal('token' in raw.data, false, '会话不能出现在响应体里');
  assert.ok(raw.data.expiresAt >= before + 30 * 24 * 60 * 60 * 1000);
  assert.ok(raw.data.expiresAt <= after + 30 * 24 * 60 * 60 * 1000);

  const cookie = raw.response.headers.get('Set-Cookie') || '';
  assert.match(cookie, /^nav_session=/);
  assert.match(cookie, /HttpOnly/, '脚本不应该能读到会话');
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=None/);
  assert.match(cookie, /Max-Age=2592000/, '30 天内不用重新登录');

  const session = sessionFrom(raw.response);
  assert.ok(session.length >= 32);
  const [payload, signature] = session.split('.');
  assert.ok(payload && signature, 'Cookie 值应为 payload.signature');
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  assert.equal(claims.sub, 'admin');
  assert.equal(claims.exp, raw.data.expiresAt);
  assert.equal(env.DB.tables.meta.size, 0, '无状态会话不得写入 D1 meta 表');
});

test('只有 Cookie 一条通道：Authorization: Bearer 不再被接受', async () => {
  const env = makeEnv();
  const { token } = await login(env);
  const withBearer = await api(env, '/api/state', { headers: { Authorization: 'Bearer ' + token } });
  assert.equal(withBearer.status, 401, 'Bearer 通道已删除，避免两条规则不一致');
  const withCookie = await api(env, '/api/state', { token });
  assert.equal(withCookie.status, 200, 'Cookie 读写都认');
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

test('PBKDF2 迭代次数超过 Workers 上限时报配置错误，不伪装成密码错误', async () => {
  // 150000 次在 Node 里能算，在 Workers 里一定失败；必须报成服务端配置问题
  const env = makeEnv({ passwordHash: pbkdf2Hash(TEST_PASSWORD, 150000) });
  const { status, data } = await login(env);
  assert.equal(status, 500);
  assert.match(data.error, /迭代次数/);
  assert.match(data.error, /hash-password\.mjs/);
  assert.equal(env.DB.tables.meta.size, 0, '配置错误不得创建会话');
});

test('同一 IP 连续 10 次密码错误后返回 429，其他 IP 不受影响', async () => {
  const env = makeEnv();
  const ip = '198.51.100.99';
  for (let i = 0; i < 10; i += 1) {
    const attempt = await login(env, 'wrong-' + i, { headers: { 'CF-Connecting-IP': ip } });
    assert.equal(attempt.status, 401, `第 ${i + 1} 次错误应是 401`);
  }
  const blocked = await login(env, TEST_PASSWORD, { headers: { 'CF-Connecting-IP': ip } });
  assert.equal(blocked.status, 429);
  assert.match(blocked.data.error, /过于频繁/);
  assert.ok(Number(blocked.response.headers.get('Retry-After')) > 0);
  assert.equal(env.DB.tables.meta.size, 0, '被限流的请求不应创建会话');

  const other = await login(env, TEST_PASSWORD, { headers: { 'CF-Connecting-IP': '198.51.100.100' } });
  assert.equal(other.status, 200, '其他 IP 不受影响');
});

test('登录成功后失败计数清零', async () => {
  const env = makeEnv();
  const ip = '198.51.100.101';
  for (let i = 0; i < 6; i += 1) {
    await login(env, 'wrong-' + i, { headers: { 'CF-Connecting-IP': ip } });
  }
  const ok = await login(env, TEST_PASSWORD, { headers: { 'CF-Connecting-IP': ip } });
  assert.equal(ok.status, 200);
  for (let i = 0; i < 9; i += 1) {
    const attempt = await login(env, 'wrong-again-' + i, { headers: { 'CF-Connecting-IP': ip } });
    assert.equal(attempt.status, 401, '清零后再错 9 次仍应是 401，不该被锁');
  }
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
  const result = await api(env, '/api/state', {
    method: 'PUT', rawBody: '[]', token: data.token
  });
  assert.equal(result.status, 400);
  assert.match(result.data.error, /JSON 对象/);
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

test('无状态会话：过期、篡改、换密钥或畸形 token 一律 401', async () => {
  const env = makeEnv();
  const { token } = await login(env);
  const ok = await api(env, '/api/state', { token });
  assert.equal(ok.status, 200);

  const [, signature] = token.split('.');
  const tamperedPayload = b64url(JSON.stringify({ sub: 'admin', iat: Date.now(), exp: Date.now() + 60_000 }));
  const tampered = await api(env, '/api/state', { token: tamperedPayload + '.' + signature });
  assert.equal(tampered.status, 401, '改 payload 必须验签失败');

  const expired = signSessionToken({ sub: 'admin', iat: Date.now() - 10_000, exp: Date.now() - 1000 });
  const expiredResult = await api(env, '/api/state', { token: expired });
  assert.equal(expiredResult.status, 401, '过期 token 必须被拒绝');

  const wrongSecretEnv = makeEnv({ sessionSecret: crypto.randomBytes(32).toString('base64url') });
  const wrongSecret = await api(wrongSecretEnv, '/api/state', { token });
  assert.equal(wrongSecret.status, 401, '换 SESSION_SECRET 后旧 token 立即失效');

  for (const bad of ['unknown-token', '.', 'a.b.c', '!!!.???']) {
    const result = await api(env, '/api/state', { token: bad });
    assert.equal(result.status, 401, `畸形 token ${bad} 必须按未登录处理`);
  }
});

test('缺少或过短的 SESSION_SECRET 返回 500 配置错误，而不是静默未登录', async () => {
  const missing = makeEnv();
  delete missing.SESSION_SECRET;
  const loginResult = await login(missing);
  assert.equal(loginResult.status, 500);
  assert.match(loginResult.data.error, /SESSION_SECRET/);

  const shortEnv = makeEnv({ sessionSecret: 'too-short' });
  const { token } = await login(makeEnv());
  const protectedResult = await api(shortEnv, '/api/state', { token });
  assert.equal(protectedResult.status, 500);
  assert.match(protectedResult.data.error, /SESSION_SECRET/);
});

test('登出不写 D1，仅下发清除 Cookie', async () => {
  const env = makeEnv();
  const { token } = await login(env);
  const result = await api(env, '/api/logout', { method: 'POST', token, headers: { Origin: ORIGIN } });
  assert.equal(result.status, 200);
  assert.equal(result.data.ok, true);
  const cookie = result.response.headers.get('Set-Cookie') || '';
  assert.match(cookie, /nav_session=;/);
  assert.match(cookie, /Max-Age=0/);
  assert.equal(env.DB.tables.meta.size, 0, '登出不得写入会话表');
});

test('请求体超过 1MB 返回 413（声明长度与实际长度均校验）', async () => {
  const env = makeEnv();
  const { data } = await login(env);
  const token = data.token;

  const declared = await api(env, '/api/state', {
    method: 'PUT',
    body: { engine: 'google', cards: [], hotSearch: [] },
    token,
    headers: { 'Content-Length': String(1024 * 1024 + 1) }
  });
  assert.equal(declared.status, 413);
  assert.match(declared.data.error, /1MB/);

  const oversized = await api(env, '/api/state', {
    method: 'PUT',
    body: { engine: 'x'.repeat(1024 * 1024 + 10), cards: [], hotSearch: [] },
    token
  });
  assert.equal(oversized.status, 413);
  assert.match(oversized.data.error, /1MB/);
  assert.equal(env.DB.get('settings', 'engine'), null, '超限请求不应写库');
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

test('整包 PUT 把设置、卡片、热搜和 updated_at 放进同一个 batch', async (t) => {
  const clock = useFakeClock(t);
  const env = makeEnv();
  const { data } = await login(env);
  const result = await api(env, '/api/state', {
    method: 'PUT',
    body: {
      engine: 'google',
      cards: [{ id: 'c1', title: '卡片', url: 'https://a.example/' }],
      hotSearch: [{ title: '热搜', url: 'https://b.example/' }]
    },
    token: data.token
  });
  assert.equal(result.status, 200);
  assert.equal(result.data.updatedAt, clock.value);
  assert.equal(env.DB.updatedAt(), clock.value);

  const batch = env.DB.lastBatch;
  const settingsInserts = batch.filter(s => s.sql.startsWith('INSERT OR REPLACE INTO settings'));
  assert.equal(settingsInserts.length, SETTINGS_KEY_COUNT, '所有设置键都要写入');
  assert.deepEqual(settingsInserts[0].params.slice(0, 3), ['engine', '"google"', clock.value]);
  assert.ok(batch.some(s => s.sql === 'DELETE FROM cards'));
  assert.ok(batch.some(s => s.sql.startsWith('INSERT INTO cards')));
  assert.ok(batch.some(s => s.sql === 'DELETE FROM hot_search'));
  assert.ok(batch.some(s => s.sql.startsWith('INSERT INTO hot_search')));
  assert.deepEqual(batch.at(-1), {
    sql: "INSERT OR REPLACE INTO meta(key, value) VALUES('updated_at', ?)",
    params: [String(clock.value)]
  }, 'updated_at 必须和这次写入一起提交');
});

test('整包 PUT 带着过期的 baseUpdatedAt 时返回 409 且不覆盖', async (t) => {
  const clock = useFakeClock(t);
  const env = makeEnv();
  const { data } = await login(env);
  const token = data.token;

  const first = await api(env, '/api/state', {
    method: 'PUT', body: { engine: 'google', cards: [], hotSearch: [] }, token
  });
  assert.equal(first.status, 200);
  const staleVersion = first.data.updatedAt;

  clock.advance(1000);
  // 另一台设备/标签页先写了一次
  const other = await api(env, '/api/state', {
    method: 'PUT', body: { engine: 'bing', cards: [], hotSearch: [] }, token
  });
  assert.equal(other.status, 200);

  const batchesBefore = env.DB.batches.length;
  const stale = await api(env, '/api/state', {
    method: 'PUT',
    body: { engine: 'duckduckgo', cards: [], hotSearch: [], baseUpdatedAt: staleVersion },
    token
  });
  assert.equal(stale.status, 409);
  assert.match(stale.data.error, /已在别处更新/);
  assert.equal(stale.data.updatedAt, other.data.updatedAt, '冲突响应要带上当前版本，客户端才知道该拉取');
  assert.equal(env.DB.batches.length, batchesBefore, '冲突时不应触发任何写库批次');
  assert.deepEqual(JSON.parse(env.DB.get('settings', 'engine').value), 'bing', '不能覆盖别处的写入');

  // 先拉取再写就正常通过
  const state = await api(env, '/api/state', { token });
  const fresh = await api(env, '/api/state', {
    method: 'PUT',
    body: { ...state.data, engine: 'baidu', baseUpdatedAt: state.data.updatedAt },
    token
  });
  assert.equal(fresh.status, 200);
  assert.deepEqual(JSON.parse(env.DB.get('settings', 'engine').value), 'baidu');
});

test('clone 状态接口需要登录，D1 为空时返回 exists=false', async () => {
  const env = makeEnv();
  const unauth = await api(env, '/api/clone/state');
  assert.equal(unauth.status, 401);
  const { token } = await login(env);
  const empty = await api(env, '/api/clone/state', { token });
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.data, { exists: false, cards: null, sites: null, updatedAt: 0 });
});

test('clone 状态整包 PUT 写入 D1 clone_state，GET 可读回；不带 base 视为覆盖', async (t) => {
  const clock = useFakeClock(t);
  const env = makeEnv();
  const { token } = await login(env);
  const payload = {
    cards: [
      { type: 'anniv', name: '纪念日' },
      { type: 'folder', name: '文件夹', items: [['爱奇艺', '013.png', 'https://www.iqiyi.com']] },
      { type: 'custom', t: 'GitHub', s: 'https://github.com', url: 'https://github.com', icon: '003.png' }
    ],
    sites: [['淘宝', '010.png', 'https://www.taobao.com']]
  };
  const saved = await api(env, '/api/clone/state', { method: 'PUT', body: payload, token });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.ok, true);
  assert.equal(saved.data.updatedAt, clock.value);
  const row = env.DB.get('clone_state', 'default');
  assert.ok(row, '应写入 clone_state default 行');
  assert.equal(JSON.parse(row.data).cards.length, 3);

  const got = await api(env, '/api/clone/state', { token });
  assert.equal(got.status, 200);
  assert.equal(got.data.exists, true);
  assert.deepEqual(got.data.cards, payload.cards);
  assert.deepEqual(got.data.sites, payload.sites);
  assert.equal(got.data.updatedAt, clock.value);

  clock.advance(10);
  const overwritten = await api(env, '/api/clone/state', { method: 'PUT', body: { cards: [], sites: [] }, token });
  assert.equal(overwritten.status, 200);
  assert.equal(overwritten.data.updatedAt, clock.value);
  const after = await api(env, '/api/clone/state', { token });
  assert.equal(after.data.cards.length, 0);
});

test('clone 状态带 baseUpdatedAt 时原子乐观锁：过期返回 409 且不覆盖，最新版本可写', async (t) => {
  const clock = useFakeClock(t);
  const env = makeEnv();
  const { token } = await login(env);
  const first = await api(env, '/api/clone/state', { method: 'PUT', body: { cards: [], sites: [] }, token });
  const v1 = first.data.updatedAt;

  clock.advance(1000);
  const other = await api(env, '/api/clone/state', {
    method: 'PUT', body: { cards: [{ type: 'weather' }], sites: [], baseUpdatedAt: v1 }, token
  });
  assert.equal(other.status, 200);
  const v2 = other.data.updatedAt;
  assert.ok(v2 > v1);

  clock.advance(1000);
  const stale = await api(env, '/api/clone/state', {
    method: 'PUT', body: { cards: [{ type: 'calendar' }], sites: [], baseUpdatedAt: v1 }, token
  });
  assert.equal(stale.status, 409);
  assert.match(stale.data.error, /已在别处更新/);
  assert.equal(stale.data.updatedAt, v2);
  assert.equal(JSON.parse(env.DB.get('clone_state', 'default').data).cards[0].type, 'weather', '冲突请求不能覆盖');

  const fresh = await api(env, '/api/clone/state', {
    method: 'PUT', body: { cards: [{ type: 'calendar' }], sites: [], baseUpdatedAt: v2 }, token
  });
  assert.equal(fresh.status, 200);
  assert.equal(JSON.parse(env.DB.get('clone_state', 'default').data).cards[0].type, 'calendar');

  const emptyEnv = makeEnv();
  const emptyLogin = await login(emptyEnv);
  const missing = await api(emptyEnv, '/api/clone/state', {
    method: 'PUT', body: { cards: [], sites: [], baseUpdatedAt: 12345 }, token: emptyLogin.token
  });
  assert.equal(missing.status, 409);
  assert.equal(missing.data.updatedAt, 0);
});

test('clone 状态校验卡片/文件夹/站点 URL 与图标路径，超限或危险协议返回 400/413', async () => {
  const env = makeEnv();
  const { token } = await login(env);
  const cases = [
    ['javascript url card', { cards: [{ type: 'custom', url: 'javascript:alert(1)' }], sites: [] }, 400],
    ['bad size', { cards: [{ type: 'tool', size: 'xl' }], sites: [] }, 400],
    ['bad icon path', { cards: [{ type: 'tool', icon: '../secret.png' }], sites: [] }, 400],
    ['javascript folder item', { cards: [{ type: 'folder', items: [['a', '001.png', 'javascript:alert(1)']] }], sites: [] }, 400],
    ['bad site url', { cards: [], sites: [['淘宝', '010.png', 'ftp://example.test']] }, 400],
    ['bad site shape', { cards: [], sites: [['淘宝', '010.png']] }, 400],
    ['too many cards', { cards: Array.from({ length: 501 }, () => ({ type: 'tool' })), sites: [] }, 413],
    ['too many sites', { cards: [], sites: Array.from({ length: 201 }, () => ['s', '001.png', 'https://a.example']) }, 413]
  ];
  for (const [name, body, expected] of cases) {
    const result = await api(env, '/api/clone/state', { method: 'PUT', body, token });
    assert.equal(result.status, expected, name);
    assert.equal(env.DB.get('clone_state', 'default'), null, `${name} 不应写库`);
  }
});

test('已删除的接口一律 404', async () => {
  const env = makeEnv();
  const { data } = await login(env);
  const cases = [
    ['PUT', '/api/settings'],
    ['POST', '/api/hot'],
    ['POST', '/api/cards'],
    ['PUT', '/api/cards/c1'],
    ['DELETE', '/api/cards/c1'],
    ['PATCH', '/api/cards/reorder'],
    ['GET', '/api/export']
  ];
  for (const [method, path] of cases) {
    const result = await api(env, path, {
      method,
      body: ['GET', 'DELETE'].includes(method) ? undefined : {},
      token: data.token
    });
    assert.equal(result.status, 404, `${method} ${path} 应该已经没有实现`);
  }
});
