// 云端核心单元验收：密码哈希、会话令牌、数据库积分台账。
// 运行：cd cloud-api && npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hashPassword, verifyPassword, signToken, verifyToken } from '../src/auth.js';
import { openDb, insertRow, row, addPoints } from '../src/db.js';

test('scrypt 密码哈希：带盐、可验证、拒绝错误密码', () => {
  const h1 = hashPassword('KakaDevOnlyFixture!2026');
  const h2 = hashPassword('KakaDevOnlyFixture!2026');
  assert.notEqual(h1, h2);
  assert.match(h1, /^scrypt\$[0-9a-f]+\$[0-9a-f]+$/);
  assert.equal(verifyPassword('KakaDevOnlyFixture!2026', h1), true);
  assert.equal(verifyPassword('KakaDevOnlyFixture!2026', h2), true);
  assert.equal(verifyPassword('wrong', h1), false);
  assert.equal(verifyPassword('KakaDevOnlyFixture!2026', 'garbage'), false);
});

test('HMAC 会话令牌可签发/校验并携带角色、机构与版本号', () => {
  const user = { id: 7, role: 'platform_admin', org_id: null, token_version: 2, account_expires_at:null };
  const token = signToken(user);
  assert.equal(token.split('.').length, 2);
  const payload = verifyToken(token);
  assert.equal(payload.uid, 7);
  assert.equal(payload.role, 'platform_admin');
  assert.equal(payload.org, null);
  assert.equal(payload.tv, 2);
  assert.ok(payload.exp > Math.floor(Date.now() / 1000));
  assert.equal(verifyToken(token + 'x'), null);
  assert.equal(verifyToken('not-a-token'), null);
});

test('积分台账：充值、扣减、余额与流水一致', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaka-db-unit-'));
  try {
    const db = openDb(path.join(dir, 'unit.sqlite'));
    const orgId = insertRow(db, 'orgs', { name: '单元测试机构', code: 'UNIT', status: 'active', balance_points: 0, created_at: '2026-01-01 00:00:00' });
    const userId = insertRow(db, 'users', { phone: '13900000000', name: '单元测试用户', role: 'org_admin', org_id: orgId, status: 'active', password_hash: hashPassword('unittest'), created_at: '2026-01-01 00:00:00' });
    let balance = addPoints(db, orgId, { userId, kind: 'recharge', points: 1000, note: '单测充值', refType: 'test', refId: 1 });
    assert.equal(balance, 1000);
    balance = addPoints(db, orgId, { userId, kind: 'ai_usage', points: -35, note: '单测扣点', refType: 'test', refId: 2 });
    assert.equal(balance, 965);
    const org = row(db, 'SELECT balance_points FROM orgs WHERE id = ?', [orgId]);
    assert.equal(Number(org.balance_points), 965);
    const ledger = db.prepare('SELECT kind, points, balance_after FROM point_ledger WHERE org_id = ? ORDER BY id').all(orgId);
    assert.deepEqual(ledger.map((x) => [x.kind, x.points, x.balance_after]), [['recharge', 1000, 1000], ['ai_usage', -35, 965]]);
    assert.throws(() => addPoints(db, orgId, { userId, kind: 'ai_usage', points: -100000, note: '超额', refType: 'test', refId: 3 }), /余额不足|积分不足|insufficient/i);
    assert.equal(Number(row(db, 'SELECT balance_points FROM orgs WHERE id = ?', [orgId]).balance_points), 965);
    db.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
