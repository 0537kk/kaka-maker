// 首次初始化：admin 凭据由部署者提供；生产绝不导入演示账号/数据。
import { row, insertRow, tx, now } from './db.js';
import { hashPassword, isUnsafeProductionPassword } from './auth.js';
import { seedDatabase } from './seed.js';

export function prepareInitialUsers(db, cloudDir, { env = process.env } = {}) {
  const production = env.NODE_ENV === 'production';
  const count = Number(row(db, 'SELECT COUNT(*) AS n FROM users').n);
  if (!production) return count ? { seeded: false, bootstrapped: false } : { ...seedDatabase(db, cloudDir), bootstrapped: false };
  if (count) {
    if (!row(db, "SELECT id FROM users WHERE role='platform_admin' AND status='active' AND org_id IS NULL AND account_expires_at IS NULL LIMIT 1")) {
      throw new Error('生产数据库缺少永久有效平台总管理员，请先完成安全的管理员恢复流程');
    }
    return { seeded: false, bootstrapped: false };
  }
  const phone = String(env.KAKA_BOOTSTRAP_ADMIN_PHONE || '').trim();
  const password = env.KAKA_BOOTSTRAP_ADMIN_PASSWORD;
  const name = String(env.KAKA_BOOTSTRAP_ADMIN_NAME || '平台总管理员').trim();
  if (!phone || !password) throw new Error('生产空库须提供 KAKA_BOOTSTRAP_ADMIN_PHONE 和 KAKA_BOOTSTRAP_ADMIN_PASSWORD，不自动创建演示账号');
  if (!/^1\d{10}$/.test(phone)) throw new Error('总管理员手机号格式不合法');
  if (typeof password !== 'string' || password.length < 12 || password.length > 128 || !/[A-Za-z]/.test(password) || !/\d/.test(password) || !/[^A-Za-z0-9]/.test(password) || isUnsafeProductionPassword(password)) throw new Error('总管理员初始密码须为 12–128 位并包含字母、数字及符号，不得使用演示或默认密码');
  if (!name || name.length > 100) throw new Error('总管理员姓名格式不合法');
  const id = tx(db, () => {
    if (Number(row(db,'SELECT COUNT(*) AS n FROM users').n)) throw new Error('已有账号，拒绝重复初始化');
    return insertRow(db,'users',{phone,name,role:'platform_admin',org_id:null,status:'active',password_hash:hashPassword(password),token_version:0,must_change_password:1,created_at:now()});
  });
  return { seeded:false,bootstrapped:true,user_id:id };
}
