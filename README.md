# WeTab 导航站

## 项目说明

本项目是一个可自托管的导航站：根目录是纯静态前端（HTML/CSS/JS），`worker/` 是 Cloudflare Worker + D1 提供的配置与卡片数据 API，管理员登录后的数据修改都写入 D1。静态站已迁到 Cloudflare Pages / Workers（新版 Pages），绑定 `nav.dvwwork.xyz`；API 部署在 Cloudflare Workers，域名 `api.dvwwork.xyz`。运行时不依赖 npm 包。

## 目录结构

```
.
├── index.html              # 静态站入口
├── app.js                  # 前端逻辑（设置页可修改 Worker API 地址）
├── styles.css              # 样式
├── styles.css              # 样式（纯 CSS 渐变，无图片资源）
├── worker/
│   ├── index.js            # Worker 入口：API 路由、登录与会话
│   └── schema.sql          # 最新建表语句（含 IF NOT EXISTS）
├── migrations/
│   └── 0001_init.sql       # D1 首版迁移，仅建表，不含破坏性删除
├── seed.sql                # 演示数据；注意：含 DELETE FROM cards，会清空卡片
├── scripts/
│   ├── hash-password.mjs   # 生成管理员密码哈希
│   └── json-to-sql.mjs     # JSON 转 SQL 工具
├── wrangler.toml           # dev / production 两套 Worker 与 D1 配置
├── .dev.vars.example       # 本地环境变量占位（不含真实值）
├── .dev.vars               # 本地真实配置（由本机复制生成，已被忽略）
├── package.json            # 脚本入口，零运行时依赖
└── README.md               # 本文档
```

## 前置条件

- Node.js 20 及以上（推荐 22+）与 npm。
- Python 3（本地静态站服务用，`python3 -m http.server`）。
- Cloudflare 账号，并已通过 CLI 登录：

```bash
npx wrangler login
```

- Wrangler 通过 `npx wrangler` 按需调用，也可以全局安装：`npm install -g wrangler`。

## 首次配置

### 1. 创建独立的开发库

```bash
npx wrangler d1 create nav-db-dev
```

把命令输出的 `database_id` 填入 `wrangler.toml` 中 `[env.dev.d1_databases]` 的 `database_id`。仓库里现有的值指向已创建的 `nav-db-dev`，换机器重搭时按新库 ID 替换。**绝不能填入生产库 ID**；`env.dev` 必须始终指向独立开发库。

### 2. 生成管理员密码哈希

```bash
read -rsp '管理员密码: ' ADMIN_PASSWORD; echo
ADMIN_PASSWORD="$ADMIN_PASSWORD" node scripts/hash-password.mjs
unset ADMIN_PASSWORD
```

也可以直接运行 `node scripts/hash-password.mjs "你的管理员密码"`，但明文会留在 shell 历史里，推荐使用上面的交互式写法。把输出的整串（`pbkdf2$150000$<盐>$<哈希>`）复制到下一步的 `.dev.vars`。当前 Worker 使用 PBKDF2-HMAC-SHA256（10 万次迭代、16 字节随机盐、32 字节摘要）；Cloudflare Workers 运行时的 PBKDF2 迭代上限是 10 万，超过会导致密码校验失败。旧格式 `salt:hash` 仍可登录，但新建环境请使用 PBKDF2。

### 3. 写入本地环境变量

```bash
cp .dev.vars.example .dev.vars
```

然后编辑 `.dev.vars`，只替换 `ADMIN_PASSWORD_HASH` 的值；`.dev.vars` 已被 `.gitignore` 忽略，切勿提交。当前版本的会话存在 D1 的 `meta` 表中，不再需要 `SESSION_SECRET`。

## 本地开发

本地同时运行静态站（端口 8766）和 API（端口 8787）：

```bash
npm run dev
```

也可以在两个终端分别启动，便于查看日志：

```bash
# 终端 1：静态站 http://localhost:8766
npm run dev:web

# 终端 2：本地 API http://127.0.0.1:8787
npm run dev:api

# 与上一条等价，可直接运行：
npx wrangler dev --local --env dev --port 8787
```

首次启动、或开发库被重置后，导入建表语句和演示数据（仅对本地库执行）：

```bash
npx wrangler d1 execute nav-db-dev --local --env dev --file=worker/schema.sql
npx wrangler d1 execute nav-db-dev --local --env dev --file=seed.sql
```

`seed.sql` 含 `DELETE FROM cards;`，只适合初始化空的开发库，**不要在生产库或需要保留数据的库上执行**。

打开 <http://localhost:8766>，进入设置页，在「Worker API 地址」中填写本地地址：

```
http://127.0.0.1:8787
```

开发环境的 `ALLOWED_ORIGINS` 只包含 `http://localhost:8766` 与 `http://127.0.0.1:8766`；请从这两个地址之一打开静态站，否则浏览器会拦截跨域请求。登录时使用 `.dev.vars` 中哈希对应的明文密码。

## Schema / 迁移 / 种子数据

- `worker/schema.sql` 是最新的幂等建表语句，可重复执行。
- `migrations/0001_init.sql` 是首版 D1 迁移，从 `worker/schema.sql` 同步而来，全部为 `IF NOT EXISTS` 建表语句，不含 `DELETE`/`DROP`，可安全应用于已有数据的库。

本地开发环境应用迁移：

```bash
npx wrangler d1 migrations apply nav-db-dev --local --env dev
```

远端开发库应用迁移（会修改云端开发库，请先确认环境为 dev）：

```bash
npx wrangler d1 migrations apply nav-db-dev --remote --env dev
```

直接使用 SQL 文件初始化远端开发库：

```bash
npx wrangler d1 execute nav-db-dev --remote --env dev --file=worker/schema.sql
npx wrangler d1 execute nav-db-dev --remote --env dev --file=seed.sql
```

生产库已有数据，通常只需在新增迁移时执行：

```bash
npx wrangler d1 migrations apply nav-db --remote --env production
```

生产环境执行任何写操作前先按下方说明备份；不要对生产库执行 `seed.sql`。

## 检查与测试

```bash
npm run check   # 四个 JS 文件的语法检查
npm test        # node:test 契约测试，零 npm 依赖
```

测试用内存里的 D1 mock 跑 Worker 的全部接口（登录、会话、限流、整包读写、版本冲突），`npm test` 已经可用，CI（`.github/workflows/ci.yml`）会在推送到 `main` 和 PR 时跑同样两步。

## 部署

1. 本地检查：

```bash
npm run check
```

2. 如有新的迁移，先备份，再应用到生产 D1：

```bash
mkdir -p backups
npx wrangler d1 export nav-db --remote --env production --output "backups/nav-db-$(date +%Y%m%d-%H%M%S).sql"
npx wrangler d1 migrations apply nav-db --remote --env production
```

3. 部署 Worker（仍使用线上 Worker 名称 `nav-api`，绑定生产 D1 与现有域名白名单）：

```bash
npm run deploy
```

4. 静态站（2026-12-15 起走 Cloudflare）：改动 `index.html` / `styles.css` / `app.js` 后，先同步到干净目录再部署：

   ```bash
   cp index.html styles.css app.js .nav-site-dist/
   wrangler deploy -c wrangler.nav-site.toml
   ```

   `.nav-site-dist/.assetsignore` 只放行这三个文件，避免把 `.git` 传上去。`wrangler.nav-site.toml` 已把 `nav.dvwwork.xyz/*` 绑到 `nav-site` Worker，证书由 Cloudflare 自动签发。确认线上设置页里的 API 地址为 `https://api.dvwwork.xyz`；`workers.dev` 域名在部分网络下 DNS 异常，不再作为默认地址。

## 安全提示

- `env.dev` 的数据库 ID 只能是独立开发库，绝不可写入生产 D1 的 ID。顶层配置不声明 D1 绑定，避免任何环境误继承生产库。
- `--local` 只操作本机 `.wrangler/` 下的模拟库；`--remote` 才会写云端。所有生产命令都必须显式带 `--env production`，且在写操作前备份。
- `.dev.vars`、`.workbuddy/` 已被忽略；不要把密码、哈希或真实数据库 ID 写进提交内容。哈希只在服务端使用，不要写进前端文件。
- 生成密码哈希时使用上面的 `read -rsp` 形式，避免明文密码进入 shell 历史。
- 开发环境的域名白名单只放本机地址；新增线上域名只修改 `[env.production.vars]`。
- `seed.sql` 含清空卡片的语句，严禁在生产环境执行。

## 备份 / 恢复 / 回滚

备份生产 D1（建议每次变更前执行）：

```bash
mkdir -p backups
npx wrangler d1 export nav-db --remote --env production --output "backups/nav-db-$(date +%Y%m%d-%H%M%S).sql"
```

恢复生产 D1（会覆盖同名记录，**先确认备份文件与当前库状态**）：

```bash
npx wrangler d1 execute nav-db --remote --env production --file=backups/nav-db-20260101-000000.sql
```

D1 没有自动回滚：恢复备份前请再导出一份当前库，以便二次回退；登录会话存于 `meta` 表中，恢复后如需强制所有人重新登录，请清理 `session:` 前缀的会话行。

回滚 Worker 代码：

```bash
git log --oneline -5
git revert <要撤销的提交 SHA>
npm run check
npm run deploy
```

回滚静态前端：`git revert <提交 SHA>`，把三个静态文件同步到 `.nav-site-dist/` 后用 `wrangler deploy -c wrangler.nav-site.toml` 重新部署；数据库结构回滚只能依赖备份恢复，不能通过代码 revert 完成。

## 数据同步与清理

- **只有一个写接口**：前端所有修改（改设置、加卡片、删卡片、调整尺寸、拖拽排序、修改文件夹里的单个链接）都合并成一次 `PUT /api/state` 整包写入。写入是单事务：设置、卡片、热搜、`meta.updated_at` 一起成功或一起失败。
- **唯一凭据是 HttpOnly Cookie**：登录后服务端下发 `nav_session`（HttpOnly、Secure、30 天），脚本拿不到也不需要拿。页面每次打开都默认拉一次 D1，所以浏览器重启、新标签页都还是自己的数据，不用每天重新登录。
- **本地缓存只是兵底**：拉取成功会把最新数据写进 `localStorage`（`wetab-nav:data:v1`），下次打开先渲染缓存、再等拉取结果。只有缓存和登录态都没了才会看到演示数据，此时状态栏会直接写「未登录：当前显示的是演示数据」。
- **覆盖保护**：整包写入时带上拉取时的 `updatedAt`，服务端发现库里已经更新就返回 409，不覆盖别处的改动；界面会提示先去「从 D1 拉取」。导入 / 恢复默认后的首次写入不带版本号，是明确的整包覆盖。
- **登录限流**：同一 IP 连错 10 次密码锁 10 分钟（单个 Worker 实例的内存计数，换边缘节点会重新计数，作用是抬高暴力破解成本）。
- 会话存在 `meta` 表的 `session:<sha256(token)>`；过期会话在每次登录时清理。

## 操作方式

- **右键卡片**：打开链接、编辑、改宽度 / 高度（1·2·4 格 / 1·2 格）、删除。
- **右键文件夹里的应用**：打开、编辑这一个链接、删除。
- **手机**：长按卡片 500ms 弹出同一个菜单，以小屏底部抽屉展示，点击区域 44px；也可以点右下角铅笔进编辑模式拖拽排序。
- 菜单之外的改动入口：左侧工具栏的「添加网址」「组件管理」，右下角的编辑模式开关，齿轮里的设置与 D1 同步。

## 已知待办

- 开发库 `database_id` 已指向独立开发库，新建环境时仍需按上面步骤重新创建并填写。
- 旧版「盐 + SHA-256」哈希仍被兼容，存量环境可逐步迁移到 PBKDF2；新环境一律使用 `scripts/hash-password.mjs` 生成的 PBKDF2 哈希。
- 整包写入是「最后写入者赢」加版本校验；两人同时改同一份数据时，后提交的一方会被拦下来拉取，不会自动合并。


## 当前线上形态（2026-12-15）

线上 `https://nav.dvwwork.xyz` 已替换为 **wetab.link 视觉复刻版**（静态单页，无 D1 依赖），源码在 `wetab-clone/`，部署目录仍是 `.nav-site-dist/`。原 D1 导航站的前端源码（`index.html / styles.css / app.js`）保留在仓库根，未被删除；要回滚就把这三个文件复制到 `.nav-site-dist/` 后重新 `wrangler deploy -c wrangler.nav-site.toml`。

复刻页数据与图标来自 2026-12-15 用 REA 抓取的 wetab.link 渲染结果与接口响应（热搜、侧栏、图标），仅作本机演示。
