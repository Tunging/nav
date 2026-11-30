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

INSERT OR REPLACE INTO meta(key, value) VALUES('schema_version', '1');

INSERT OR REPLACE INTO settings(key, value, updated_at) VALUES('engine', '"baidu"', 1796019434812);
INSERT OR REPLACE INTO settings(key, value, updated_at) VALUES('wallpaper', '{"style":"hill","blur":0,"dim":0.1}', 1796019434812);
INSERT OR REPLACE INTO settings(key, value, updated_at) VALUES('anniversary', '{"title":"与 Tina 相识","date":"2020-05-20"}', 1796019434812);
INSERT OR REPLACE INTO settings(key, value, updated_at) VALUES('weather', '{"city":"北京 · 东城","temp":"15°","condition":"晴","range":"15° ~ -1°"}', 1796019434812);
INSERT OR REPLACE INTO settings(key, value, updated_at) VALUES('categories', '[{"id":"home","name":"主页"},{"id":"office","name":"AI办公"},{"id":"tools","name":"工具"},{"id":"shopping","name":"购物"}]', 1796019434812);
INSERT OR REPLACE INTO settings(key, value, updated_at) VALUES('version', '1', 1796019434812);
DELETE FROM cards;
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('anniv', 'home', 'anniversary', '', '', '', '', '', '4', '2', '0', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('ai-promo', 'home', 'promo', 'WeTab AI', '简单高效智能', 'https://www.wetab.link', '', '', '2', '2', '1', '{"style":"promo-ai","cta":"Start"}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('ppt-promo', 'home', 'promo', 'AI PPT', 'AI一键生成PPT', 'https://www.wetab.link', '', '', '2', '2', '2', '{"style":"promo-ppt","cta":"Start Now"}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('hot', 'home', 'hot', '', '', '', '', '', '2', '2', '3', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('folder', 'home', 'folder', '文件夹', '', '', '', '', '2', '2', '4', '{"items":[{"name":"爱奇艺","mark":"IQ","color":"#00be06","url":"https://www.iqiyi.com"},{"name":"QQ","mark":"Q","color":"#12b7f5","url":"https://im.qq.com"},{"name":"抖音","mark":"抖","color":"#161823","url":"https://www.douyin.com"},{"name":"豆包","mark":"豆","color":"#6f5cff","url":"https://www.doubao.com"},{"name":"YouTube","mark":"▶","color":"#ff0033","url":"https://www.youtube.com"},{"name":"知乎","mark":"知","color":"#0066ff","url":"https://www.zhihu.com"}]}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('writing', 'home', 'mini', 'AI写作', '启发灵感、一键成文', 'https://www.wetab.link', '', '', '2', '1', '5', '{"style":"mini-ai"}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('ppt-tpl', 'home', 'mini', 'PPT模板', '在线编辑', 'https://www.wetab.link', '', '', '2', '1', '6', '{"style":"mini-ppt"}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('calendar', 'home', 'calendar', '', '', '', '', '', '2', '1', '7', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('xhs-tpl', 'home', 'mini', '小红书模板', '在线编辑', 'https://www.xiaohongshu.com', '', '', '2', '1', '8', '{"style":"mini-xhs"}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('weather', 'home', 'weather', '', '', '', '', '', '2', '1', '9', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('image-editor', 'home', 'mini', '图片编辑器', '在线图片编辑', 'https://www.wetab.link', '', '', '2', '1', '10', '{"style":"mini-image"}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('mindmap', 'home', 'mindmap', 'AI 思维导图', '让想法变成图片 简单好用 >>', 'https://www.wetab.link', '', '', '2', '1', '11', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('pdf', 'home', 'pdf', 'PDF 工具箱', '全能转换选手', 'https://www.wetab.link', '', '', '2', '1', '12', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('taobao', 'home', 'link', '爱淘宝', '', 'https://www.taobao.com', '淘', '#ff5000', '1', '1', '13', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('jd', 'home', 'link', '京东商城', '', 'https://www.jd.com', 'JD', '#e1251b', '1', '1', '14', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('write-cat', 'home', 'link', '秘塔写作猫', '', 'https://xiezuocat.com', '猫', '#3d7eff', '1', '1', '15', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('baidu', 'home', 'link', '百度', '', 'https://www.baidu.com', '百', '#2932e1', '1', '1', '16', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('tmall', 'home', 'link', '天猫精选', '', 'https://www.tmall.com', '猫', '#ff0036', '1', '1', '17', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('vip', 'home', 'link', '唯品会', '', 'https://www.vip.com', '唯', '#f1017d', '1', '1', '18', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('gaoding', 'home', 'link', '稿定设计', '', 'https://www.gaoding.com', '稿', '#ff5c38', '1', '1', '19', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('metaso', 'home', 'link', '秘塔AI搜索', '', 'https://metaso.cn', '秘', '#4a5bd6', '1', '1', '20', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('ai-whirl', 'home', 'link', 'AI旋风', '', 'https://www.aixuanfeng.cn', 'AI', '#8b5cf6', '1', '1', '21', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('office-writing', 'office', 'link', 'AI写作', '', 'https://www.wetab.link', '写', '#6f5cff', '1', '1', '22', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('office-ppt', 'office', 'link', 'AI PPT', '', 'https://www.wetab.link', 'PPT', '#ff6744', '1', '1', '23', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('office-mind', 'office', 'link', '思维导图', '', 'https://www.wetab.link', '图', '#36c2b8', '1', '1', '24', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('office-doc', 'office', 'link', '腾讯文档', '', 'https://docs.qq.com', '文', '#1677ff', '1', '1', '25', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('office-feishu', 'office', 'link', '飞书', '', 'https://www.feishu.cn', '飞', '#3370ff', '1', '1', '26', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('office-notion', 'office', 'link', 'Notion', '', 'https://www.notion.so', 'N', '#111827', '1', '1', '27', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('office-translate', 'office', 'link', 'DeepL 翻译', '', 'https://www.deepl.com/translator', 'D', '#0f2b5b', '1', '1', '28', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('office-pdf', 'office', 'link', 'PDF 工具箱', '', 'https://www.wetab.link', 'PDF', '#2474fc', '1', '1', '29', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('tool-github', 'tools', 'link', 'GitHub', '', 'https://github.com', 'GH', '#24292f', '1', '1', '30', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('tool-chatgpt', 'tools', 'link', 'ChatGPT', '', 'https://chatgpt.com', 'AI', '#10a37f', '1', '1', '31', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('tool-doubao', 'tools', 'link', '豆包', '', 'https://www.doubao.com', '豆', '#6f5cff', '1', '1', '32', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('tool-metaso', 'tools', 'link', '秘塔AI搜索', '', 'https://metaso.cn', '秘', '#4a5bd6', '1', '1', '33', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('tool-iqiyi', 'tools', 'link', '爱奇艺', '', 'https://www.iqiyi.com', 'IQ', '#00be06', '1', '1', '34', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('tool-zhihu', 'tools', 'link', '知乎', '', 'https://www.zhihu.com', '知', '#0066ff', '1', '1', '35', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('tool-weather', 'tools', 'link', '中国天气', '', 'https://www.weather.com.cn', '天', '#3c93fc', '1', '1', '36', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('tool-calendar', 'tools', 'link', '日历', '', 'https://www.timeanddate.com/calendar/', '日', '#f59e0b', '1', '1', '37', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('shop-taobao', 'shopping', 'link', '淘宝', '', 'https://www.taobao.com', '淘', '#ff5000', '1', '1', '38', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('shop-jd', 'shopping', 'link', '京东', '', 'https://www.jd.com', 'JD', '#e1251b', '1', '1', '39', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('shop-tmall', 'shopping', 'link', '天猫', '', 'https://www.tmall.com', '猫', '#ff0036', '1', '1', '40', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('shop-vip', 'shopping', 'link', '唯品会', '', 'https://www.vip.com', '唯', '#f1017d', '1', '1', '41', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('shop-pdd', 'shopping', 'link', '拼多多', '', 'https://www.pinduoduo.com', '拼', '#e02e24', '1', '1', '42', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('shop-douyin', 'shopping', 'link', '抖音商城', '', 'https://www.douyin.com', '抖', '#161823', '1', '1', '43', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('shop-suning', 'shopping', 'link', '苏宁易购', '', 'https://www.suning.com', '苏', '#ffaa00', '1', '1', '44', '{}', '1796019434812', '1796019434812');
INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES('shop-amazon', 'shopping', 'link', 'Amazon', '', 'https://www.amazon.com', 'a', '#ff9900', '1', '1', '45', '{}', '1796019434812', '1796019434812');
DELETE FROM hot_search;
INSERT INTO hot_search(id, title, url, sort_order) VALUES('hot-1', '保护好传承好利用好非物质文化遗产', 'https://www.baidu.com/s?wd=非物质文化遗产', 0);
INSERT INTO hot_search(id, title, url, sort_order) VALUES('hot-2', '中国人真是“走到哪吃到哪”', 'https://www.baidu.com/s?wd=中国人走到哪吃到哪', 1);
INSERT INTO hot_search(id, title, url, sort_order) VALUES('hot-3', '05后女大学生反向代购月入6万多', 'https://www.baidu.com/s?wd=05后女大学生反向代购', 2);
INSERT INTO hot_search(id, title, url, sort_order) VALUES('hot-4', '圆满成功！神舟二十三号返回全记录', 'https://www.baidu.com/s?wd=神舟二十三号返回', 3);
INSERT INTO hot_search(id, title, url, sort_order) VALUES('hot-5', '3名游客误入婚宴随礼300元', 'https://www.baidu.com/s?wd=游客误入婚宴随礼', 4);
INSERT OR REPLACE INTO meta(key, value) VALUES('updated_at', '1796019434812');
