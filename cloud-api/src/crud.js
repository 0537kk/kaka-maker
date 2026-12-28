// 通用 CRUD 路由工厂：机构数据自动按 org_id 隔离；平台侧不受租户限制。
import { rows, row, run, insertRow, updateRow, now, pick } from './db.js';

export class HttpError extends Error {
  constructor(status, message, code = 'bad_request') {
    super(message);
    this.statusCode = status;
    this.code = code;
  }
}

const boolInt = (v) => (v === true || v === 1 || v === '1' || v === 'true' ? 1 : v === false || v === 0 || v === '0' || v === 'false' ? 0 : v);

export function registerCrud(app, db, opts) {
  const {
    base, table, preHandler, scope = null, allowed = [], filters = [], searchFields = [],
    readOnly = false, order = 'id DESC', hooks = {}, idColumn = 'id', jsonPassThrough = true,
  } = opts;
  const isOrg = scope === 'org';

  const loadScoped = (req, id) => {
    const r = row(db, `SELECT * FROM ${table} WHERE ${idColumn} = ?`, [id]);
    if (!r) throw new HttpError(404, '记录不存在', 'not_found');
    if (isOrg && Number(r.org_id) !== Number(req.user.org_id)) throw new HttpError(404, '记录不存在', 'not_found');
    return r;
  };

  const clean = (body, req, existing = null) => {
    const data = pick(body || {}, allowed);
    for (const k of Object.keys(data)) {
      if (typeof data[k] === 'boolean') data[k] = boolInt(data[k]);
      if (jsonPassThrough && data[k] !== null && typeof data[k] === 'object' && !Array.isArray(data[k])) data[k] = JSON.stringify(data[k]);
      else if (Array.isArray(data[k])) data[k] = JSON.stringify(data[k]);
    }
    if (isOrg) data.org_id = Number(req.user.org_id);
    return data;
  };

  app.get(base, { preHandler }, async (req) => {
    const q = req.query || {};
    const where = []; const params = [];
    if (isOrg) { where.push('org_id = ?'); params.push(req.user.org_id); }
    for (const f of filters) {
      const [param, col] = Array.isArray(f) ? f : [f, f];
      const v = q[param];
      if (v === undefined || v === '' || v === 'all' || v === null) continue;
      const values = Array.isArray(v) ? v : [v];
      where.push(`${col} IN (${values.map(() => '?').join(',')})`);
      params.push(...values);
    }
    if (q.q && searchFields.length) {
      where.push('(' + searchFields.map(c => `${c} LIKE ?`).join(' OR ') + ')');
      for (let i = 0; i < searchFields.length; i++) params.push(`%${q.q}%`);
    }
    if (hooks.where) {
      const extra = hooks.where(req);
      if (extra?.sql) { where.push(extra.sql); params.push(...(extra.params || [])); }
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const page = Math.max(1, Number(q.page) || 1);
    const pageSize = Math.min(200, Math.max(1, Number(q.page_size ?? q.pageSize ?? 50) || 50));
    const total = row(db, `SELECT COUNT(*) AS n FROM ${table} ${whereSql}`, params).n;
    const list = rows(db, `SELECT * FROM ${table} ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`, [...params, pageSize, (page - 1) * pageSize]);
    return { data: list, total, page, page_size: pageSize };
  });

  app.get(`${base}/:id`, { preHandler }, async (req) => {
    return { data: loadScoped(req, req.params.id) };
  });

  if (!readOnly) {
    app.post(base, { preHandler }, async (req, reply) => {
      let data = clean(req.body, req);
      if (hooks.beforeCreate) data = (await hooks.beforeCreate(data, req)) || data;
      if (hooks.validate) await hooks.validate(data, req, null);
      if (hooks.touch) data.updated_at = now();
      const id = insertRow(db, table, data);
      const created = row(db, `SELECT * FROM ${table} WHERE ${idColumn} = ?`, [id]);
      if (hooks.afterCreate) await hooks.afterCreate(created, req, data);
      return reply.code(201).send({ data: created });
    });

    const updateHandler = async (req, reply) => {
      const existing = loadScoped(req, req.params.id);
      let data = clean(req.body, req, existing);
      if (hooks.beforeUpdate) data = (await hooks.beforeUpdate(data, req, existing)) || data;
      if (hooks.validate) await hooks.validate(data, req, existing);
      if (hooks.touch) data.updated_at = now();
      updateRow(db, table, existing[idColumn], data);
      const updated = row(db, `SELECT * FROM ${table} WHERE ${idColumn} = ?`, [existing[idColumn]]);
      if (hooks.afterUpdate) await hooks.afterUpdate(updated, req, existing);
      return { data: updated };
    };
    app.put(`${base}/:id`, { preHandler }, updateHandler);
    app.patch(`${base}/:id`, { preHandler }, updateHandler);

    app.delete(`${base}/:id`, { preHandler }, async (req) => {
      const existing = loadScoped(req, req.params.id);
      if (hooks.beforeDelete) await hooks.beforeDelete(existing, req);
      if (opts.softDelete) {
        const patch = typeof opts.softDelete === 'function' ? opts.softDelete(existing, req) : opts.softDelete;
        updateRow(db, table, existing[idColumn], { ...patch, updated_at: now() });
      } else {
        run(db, `DELETE FROM ${table} WHERE ${idColumn} = ?`, [existing[idColumn]]);
        if (hooks.afterDelete) await hooks.afterDelete(existing, req);
      }
      return { ok: true };
    });
  }
}

export { boolInt };
