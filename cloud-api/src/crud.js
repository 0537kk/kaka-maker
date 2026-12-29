// 通用 CRUD 路由工厂：机构数据自动按 org_id 隔离；平台侧不受租户限制。
import { rows, row, run, insertRow, updateRow, now, pick, tx } from './db.js';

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
  const present = (row,req) => hooks.present ? hooks.present(row,req) : row;

  const loadScoped = (req, id) => {
    const where = [`${idColumn} = ?`]; const params = [id];
    if (isOrg) { where.push('org_id = ?'); params.push(req.user.org_id); }
    const extra = hooks.where?.(req);
    if (extra?.sql) { where.push('('+extra.sql+')'); params.push(...(extra.params||[])); }
    const r = row(db, `SELECT * FROM ${table} WHERE ${where.join(' AND ')}`, params);
    if (!r) throw new HttpError(404, '记录不存在', 'not_found');
    if (isOrg && Number(r.org_id) !== Number(req.user.org_id)) throw new HttpError(404, '记录不存在', 'not_found');
    if (hooks.assertTarget) hooks.assertTarget(req,r);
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
    return { data: list.map(item=>present(item,req)), total, page, page_size: pageSize };
  });

  app.get(`${base}/:id`, { preHandler }, async (req) => {
    return { data: present(loadScoped(req, req.params.id),req) };
  });

  if (!readOnly) {
    // Some security-sensitive CRUD resources use synchronous hooks so validation, writes and
    // audit records execute in a single SQLite transaction. Other existing hooks may be async.
    const mutate = async operation => {
      if (opts.atomic) return tx(db,()=>{
        const generator=operation();
        let state=generator.next();
        while (!state.done) {
          if (state.value && typeof state.value.then==='function') throw new Error('Atomic CRUD hooks must be synchronous');
          state=generator.next(state.value);
        }
        return state.value;
      });
      const generator=operation();
      let state=generator.next();
      while (!state.done) state=generator.next(await state.value);
      return state.value;
    };
    app.post(base, { preHandler }, async (req, reply) => {
      const created = await mutate(function*() {
        let data = clean(req.body, req);
        if (hooks.beforeCreate) data = (yield hooks.beforeCreate(data, req)) || data;
        if (hooks.validate) yield hooks.validate(data, req, null);
        if (hooks.touch) data.updated_at = now();
        const id = insertRow(db, table, data);
        const created = row(db, `SELECT * FROM ${table} WHERE ${idColumn} = ?`, [id]);
        if (hooks.afterCreate) yield hooks.afterCreate(created, req, data);
        return created;
      });
      return reply.code(201).send({ data: present(created,req) });
    });

    const updateHandler = async (req) => {
      const updated=await mutate(function*() {
        const existing = loadScoped(req, req.params.id);
        let data = clean(req.body, req, existing);
        if (hooks.beforeUpdate) data = (yield hooks.beforeUpdate(data, req, existing)) || data;
        if (hooks.validate) yield hooks.validate(data, req, existing);
        if (hooks.touch) data.updated_at = now();
        updateRow(db, table, existing[idColumn], data);
        const updated = row(db, `SELECT * FROM ${table} WHERE ${idColumn} = ?`, [existing[idColumn]]);
        if (hooks.afterUpdate) yield hooks.afterUpdate(updated, req, existing);
        return updated;
      });
      return { data: present(updated,req) };
    };
    app.put(`${base}/:id`, { preHandler }, updateHandler);
    app.patch(`${base}/:id`, { preHandler }, updateHandler);

    app.delete(`${base}/:id`, { preHandler }, async (req) => {
      await mutate(function*() {
        const existing = loadScoped(req, req.params.id);
        if (hooks.beforeDelete) yield hooks.beforeDelete(existing, req);
        if (opts.softDelete) {
          const patch = typeof opts.softDelete === 'function' ? opts.softDelete(existing, req) : opts.softDelete;
          const data = { ...patch };
          if (hooks.touch) data.updated_at=now();
          updateRow(db, table, existing[idColumn], data);
        } else run(db, `DELETE FROM ${table} WHERE ${idColumn} = ?`, [existing[idColumn]]);
        if (hooks.afterDelete) yield hooks.afterDelete(existing, req);
      });
      return { ok: true };
    });
  }
}

export { boolInt };
