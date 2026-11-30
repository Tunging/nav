CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  subtitle TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  mark TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '',
  cols INTEGER NOT NULL DEFAULT 1,
  rows INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  extra_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cards_category_order ON cards(category, sort_order);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS hot_search (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  url TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- meta 中的 session:<token哈希> 行用于登录会话，value 为 {"exp": 过期毫秒时间戳}；
-- 登出会删除对应行，无需单独建表或迁移。
INSERT OR REPLACE INTO meta(key, value) VALUES('schema_version', '1');
