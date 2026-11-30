import fs from 'node:fs';

const inputPath = process.argv[2];
if (!inputPath) {
  console.error('用法: node scripts/json-to-sql.mjs path/to/bookmarks.json > seed.sql');
  process.exit(1);
}

const data = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
const schema = fs.readFileSync(new URL('../worker/schema.sql', import.meta.url), 'utf8');
const now = Date.now();
const baseKeys = ['id', 'category', 'type', 'title', 'subtitle', 'url', 'mark', 'color', 'cols', 'rows', 'sort_order'];
const esc = value => "'" + String(value == null ? '' : value).replace(/'/g, "''") + "'";
const lines = [schema.trim(), ''];

const settings = {
  engine: data.engine || 'baidu',
  wallpaper: data.wallpaper || { style: 'hill', blur: 0, dim: 0.1 },
  anniversary: data.anniversary || { title: '纪念日', date: '2020-05-20' },
  weather: data.weather || {},
  categories: data.categories || [{ id: 'home', name: '主页' }],
  version: data.version || 1
};

for (const [key, value] of Object.entries(settings)) {
  lines.push(`INSERT OR REPLACE INTO settings(key, value, updated_at) VALUES(${esc(key)}, ${esc(JSON.stringify(value))}, ${now});`);
}

lines.push('DELETE FROM cards;');
(data.cards || []).forEach((card, index) => {
  const extra = Object.fromEntries(Object.entries(card).filter(([key]) => !baseKeys.includes(key)));
  lines.push(
    'INSERT INTO cards(id, category, type, title, subtitle, url, mark, color, cols, rows, sort_order, extra_json, created_at, updated_at) VALUES(' +
    [card.id, card.category || 'home', card.type || 'link', card.title || '', card.subtitle || '', card.url || '', card.mark || '', card.color || '',
      Number(card.cols) || 1, Number(card.rows) || 1, index, JSON.stringify(extra), now, now].map(esc).join(', ') + ');'
  );
});

lines.push('DELETE FROM hot_search;');
(data.hotSearch || []).forEach((item, index) => {
  lines.push(
    `INSERT INTO hot_search(id, title, url, sort_order) VALUES(${esc('hot-' + (index + 1))}, ${esc(item.title || '')}, ${esc(item.url || '')}, ${index});`
  );
});

lines.push(`INSERT OR REPLACE INTO meta(key, value) VALUES('updated_at', '${now}');`);
console.log(lines.join('\n'));
