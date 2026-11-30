import crypto from 'node:crypto';

const password = process.argv[2];
if (!password) {
  console.error('用法: node scripts/hash-password.mjs "你的管理员密码"');
  process.exit(1);
}

const salt = crypto.randomBytes(16);
const hash = crypto.createHash('sha256').update(salt).update(password, 'utf8').digest();
console.log(salt.toString('hex') + ':' + hash.toString('hex'));
