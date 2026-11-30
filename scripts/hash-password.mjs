import crypto from 'node:crypto';

// 口令可通过参数或环境变量 ADMIN_PASSWORD 传入，避免明文进入 shell 历史
const password = process.argv[2] || process.env.ADMIN_PASSWORD;
if (!password) {
  console.error('用法: node scripts/hash-password.mjs "你的管理员密码"');
  console.error('或使用: ADMIN_PASSWORD=... node scripts/hash-password.mjs');
  process.exit(1);
}

const iterations = 150000;
const salt = crypto.randomBytes(16);
const hash = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256');
console.log(`pbkdf2$${iterations}$${salt.toString('hex')}$${hash.toString('hex')}`);
