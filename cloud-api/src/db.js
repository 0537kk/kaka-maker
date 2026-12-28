// 咔咔创客 · SQLite 数据层（Node 22 内置 node:sqlite，无原生编译依赖）
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = process.env.KAKA_DATA_DIR || path.resolve(__dirname, '..', 'data');
export const CLOUD_DIR = path.join(DATA_DIR, 'cloud');

export function openDb(dbPath = process.env.KAKA_DB || path.join(DATA_DIR, 'kaka.sqlite')) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.mkdirSync(CLOUD_DIR, { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = OFF; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  return db;
}

export const rows = (db, sql, params = []) => db.prepare(sql).all(...params);
export const row = (db, sql, params = []) => db.prepare(sql).get(...params);
export const run = (db, sql, params = []) => db.prepare(sql).run(...params);

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function now() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

export function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

export function insertRow(db, table, data) {
  const keys = Object.keys(data);
  const sql = `INSERT INTO ${table} (${keys.map(k => `"${k}"`).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`;
  const res = db.prepare(sql).run(...keys.map(k => normalize(data[k])));
  return Number(res.lastInsertRowid);
}

export function updateRow(db, table, id, data) {
  const keys = Object.keys(data);
  if (!keys.length) return 0;
  const sql = `UPDATE ${table} SET ${keys.map(k => `"${k}" = ?`).join(', ')} WHERE id = ?`;
  const res = db.prepare(sql).run(...keys.map(k => normalize(data[k])), id);
  return Number(res.changes);
}

function normalize(v) {
  if (v === undefined) return null;
  if (v !== null && typeof v === 'object') return JSON.stringify(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

export function placeholders(arr) {
  return arr.map(() => '?').join(',');
}

export function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}

/** 计算并写入积分变动（同一事务内调用），返回最新余额。points 为负数表示扣减。 */
export function addPoints(db, orgId, { userId = null, kind, points, note = '', refType = null, refId = null }) {
  const org = row(db, 'SELECT balance_points FROM orgs WHERE id = ?', [orgId]);
  if (!org) throw new Error('机构不存在');
  const balance = Number(org.balance_points || 0) + Number(points);
  if (balance < 0) {
    const err = new Error('机构积分余额不足');
    err.statusCode = 402;
    err.code = 'insufficient_points';
    throw err;
  }
  run(db, 'UPDATE orgs SET balance_points = ? WHERE id = ?', [balance, orgId]);
  run(db, 'INSERT INTO point_ledger (org_id, user_id, kind, points, balance_after, note, ref_type, ref_id, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    [orgId, userId, kind, points, balance, note, refType, refId, now()]);
  return balance;
}
