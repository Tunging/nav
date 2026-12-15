-- 湿塔复刻版状态持久化到 D1；同时移除旧版 D1 会话行的依赖（新代码不再读写 session:*）。
-- 幂等建表，不删除任何已有业务数据；旧 session:* 行可以保留不动，新代码已不再读取。

CREATE TABLE IF NOT EXISTS clone_state (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT OR REPLACE INTO meta(key, value) VALUES('schema_version', '2');
