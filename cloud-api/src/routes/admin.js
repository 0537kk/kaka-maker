// 平台管理端 /api/admin/*（平台超管）
import { rows, row, run, tx, now, insertRow, updateRow, parseJson, addPoints } from '../db.js';
import { guard, hashPassword, publicUser, validNewPassword } from '../auth.js';
import { ROLE_PERMISSIONS, ACCOUNT_STATUSES, ORG_STATUSES, auditAction } from '../permissions.js';
import { HttpError, registerCrud, boolInt } from '../crud.js';
import {retireAuthTickets} from '../auth-mfa.js';
import { publicProviderConfig, saveProviderConfig, saveModelBinding, testProviderConnection, discoverProviderModels, ensureProvider, validateCodePrice } from '../ai-provider.js';

import {registerCapabilities} from '../ai-capabilities.js';
import {acceptanceSnapshot,acceptancePlan} from '../ai-acceptance.js';
import {publicAsrConfig,saveAsrConfig} from '../asr-service.js';
import {publicSmsStatus} from '../sms-service.js';
import { validateOrgServiceWindow, orgServiceError } from '../org-service-window.js';
import { assertAccountSeatChange, validateSeatCapacityChanges, orgEntitlements } from '../seat-entitlements.js';
import { normalizeAccountExpiry, accountExpiryError } from '../account-expiry.js';
import { assertPermanentPlatformAdmin, retireAccountExpiryCredentials } from '../account-expiry-records.js';
import { validatePackageMetadata, packageModelOptions, presentPackage, assertPackageNotReferenced, validatePackageAccountFields } from '../package-rules.js';
import { ratePolicy,effectiveRatePolicy,presentRateRule,validateRateRule,validateRateDefault,canonicalRateScope } from '../org-rate-limits.js';

export default async function adminRoutes(app, { db }) {
  const admin = guard(db, ['platform_admin'], 'platform.manage');
  ensureProvider(db);
  registerCapabilities(app,db);
  const passwordHash = (supplied) => {
    const password = supplied;
    if (!validNewPassword(password)) throw new HttpError(400, '请设置符合安全要求的密码', 'weak_password');
    return hashPassword(password);
  };
  const validatePhone = (phone, exclude = null) => {
    if (!/^1\d{10}$/.test(String(phone || ''))) throw new HttpError(400, '手机号格式不正确', 'invalid_phone');
    if (row(db, 'SELECT id FROM users WHERE phone = ? AND (? IS NULL OR id <> ?)', [phone,exclude,exclude])) {
      throw new HttpError(409, '该手机号已存在', 'phone_taken');
    }
  };
  const validateAccount = (u) => {
    if (!Object.hasOwn(ROLE_PERMISSIONS, u.role)) throw new HttpError(400,'角色不合法','invalid_role');
    if (!ACCOUNT_STATUSES.includes(u.status)) throw new HttpError(400,'账号状态不合法','invalid_status');
    if (!String(u.name||'').trim()) throw new HttpError(400,'请填写姓名','invalid_name');
    if (u.role==='platform_admin') {
      if (u.org_id!==null && u.org_id!==undefined) throw new HttpError(400,'平台管理员不得归属机构','invalid_org');
      if (u.package_id != null) throw new HttpError(400,'平台管理员不得绑定机构套餐','invalid_package');
    } else {
      if (!Number.isSafeInteger(Number(u.org_id)) || Number(u.org_id)<=0 || !row(db,'SELECT id FROM orgs WHERE id=?',[u.org_id])) {
        throw new HttpError(400,'该角色必须归属有效机构','org_required');
      }
      if (u.package_id !== null && u.package_id !== undefined && !row(db,'SELECT id FROM billing_packages WHERE id=? AND org_id=?',[u.package_id,u.org_id])) throw new HttpError(400,'积分套餐不存在或不属于本机构','invalid_package');
    }
  };
  const assertAdminPreserved = (before, after, req) => {
    if (before.id===req.user.id && (after.status!=='active' || after.role!=='platform_admin' || after.org_id!=null || accountExpiryError(after))) throw new HttpError(400,'不能停用、删除、降级或立即使自己的平台管理员账号过期','self_lock');
    assertPermanentPlatformAdmin(db,before,after);
    if (before.status!=='active' || !['platform_admin','org_admin'].includes(before.role)) return;
    if (after.status==='active' && after.role===before.role && (after.org_id??null)===(before.org_id??null)) return;
    const isPlatform = before.role==='platform_admin';
    if (!isPlatform && row(db,'SELECT status FROM orgs WHERE id=?',[before.org_id])?.status!=='active') return;
    const count = isPlatform
      ? row(db,"SELECT COUNT(*) AS n FROM users WHERE role='platform_admin' AND status='active' AND org_id IS NULL AND id<>?",[before.id]).n
      : row(db,"SELECT COUNT(*) AS n FROM users WHERE role='org_admin' AND status='active' AND org_id=? AND id<>?",[before.org_id,before.id]).n;
    if (!Number(count)) throw new HttpError(409,'至少保留一个有效管理员账号','last_admin');
  };


  // ---------- 机构管理 ----------
  registerCrud(app, db, {
    base: '/api/admin/orgs', table: 'orgs', preHandler: admin, atomic: true,
    softDelete: () => ({status:'closed'}),
    allowed: ['name', 'code', 'contact', 'phone', 'region', 'address', 'status', 'plan', 'seats_teacher', 'seats_student', 'contract_start', 'contract_end', 'notes'],
    filters: ['status', 'region', 'plan'], searchFields: ['name', 'code', 'contact', 'phone'],
    hooks: {
      beforeCreate(data) {
        return {...data,balance_points:0};
      },
      validate(data, req, existing) {
        const raw=req.body || {};
        if(Object.hasOwn(raw,'admin_account_expires_at')){
          if(existing||!raw.admin_phone)throw new HttpError(400,'仅可在新建机构并指定首位管理员时设置其账号有效期','account_expiry_invalid');
          normalizeAccountExpiry(raw.admin_account_expires_at);
        }
        validateSeatCapacityChanges(db,raw,data,existing);
        const start=Object.hasOwn(raw,'contract_start')?raw.contract_start:existing?.contract_start;
        const end=Object.hasOwn(raw,'contract_end')?raw.contract_end:existing?.contract_end;
        Object.assign(data,validateOrgServiceWindow(start,end));
        if (Object.hasOwn(raw,'balance_points')) {
          if (existing) throw new HttpError(400,'机构可用积分由积分流水管理，不能通过编辑档案覆盖','balance_read_only');
          const initial=req.body.balance_points;
          if (!Number.isSafeInteger(initial)||initial<0) throw new HttpError(400,'初始积分必须为非负安全整数','invalid_initial_balance');
        }
        if (!String(data.name ?? existing?.name ?? '').trim()) throw new HttpError(400, '请填写机构名称', 'invalid_name');
        if (!ORG_STATUSES.includes(data.status ?? existing?.status ?? 'active')) throw new HttpError(400,'机构状态不合法','invalid_status');
        if (!existing && req.body?.admin_phone) {
          validatePhone(req.body.admin_phone);
          if (!validNewPassword(req.body.admin_password ?? (process.env.NODE_ENV==='production' ? '' : '123456'))) throw new HttpError(400,'请设置机构管理员安全密码','weak_password');
        }
      },
      afterCreate(org, req) {
        const initial=req.body?.balance_points ?? 0;
        if(initial>0){
          org.balance_points=addPoints(db,org.id,{kind:'initial_grant',points:initial,note:'新建机构初始积分发放',refType:'org',refId:org.id});
          auditAction(db,req,{action:'billing.initial_grant',target_type:'org',target_id:org.id,org_id:org.id,detail:{points:initial}});
        }
        run(db, 'INSERT OR IGNORE INTO account_policies (org_id, unified_activation, updated_at) VALUES (?, 0, ?)', [org.id, now()]);
        run(db, 'INSERT OR IGNORE INTO hackathon_settings (org_id, season, reward_points, student_entry_enabled, status, updated_at) VALUES (?, ?, 100, 1, \'active\', ?)', [org.id, `${new Date().getFullYear()} 创意黑客松`, now()]);
        // New institutions inherit the live platform default in every scope; explicit overrides are opt-in.
        run(db, 'INSERT INTO billing_packages (org_id, name, monthly_points, monthly_price, features_json, sort, active, created_at) VALUES (?,?,?,?,?,?,1,?)', [org.id, '体验套餐', 1000, 0, JSON.stringify(['生图', '视频', '播客', '配音']), 1, now()]);
        const adminPhone = req.body?.admin_phone;
        if (adminPhone) {
          if (row(db, 'SELECT id FROM users WHERE phone = ?', [adminPhone])) throw new HttpError(409, '管理员手机号已存在', 'phone_taken');
          const aid=insertRow(db, 'users', { phone: adminPhone, name: req.body?.admin_name || `${org.name} 管理员`, role: 'org_admin', org_id: org.id, password_hash: passwordHash(req.body?.admin_password), must_change_password:1, status: 'active', account_expires_at:Object.hasOwn(req.body||{},'admin_account_expires_at')?normalizeAccountExpiry(req.body.admin_account_expires_at):null, created_at: now() });
          auditAction(db,req,{action:'account.create',target_type:'user',target_id:aid,org_id:org.id,detail:{role:'org_admin'}});
        }
        auditAction(db,req,{action:'org.create',target_type:'org',target_id:org.id,org_id:org.id});
      },
      afterUpdate(updated,req,previous) {
        const serviceWindowChanged=updated.contract_start!==previous.contract_start||updated.contract_end!==previous.contract_end;
        const capacityChanged=updated.seats_teacher!==previous.seats_teacher||updated.seats_student!==previous.seats_student;
        if (updated.status!==previous.status || serviceWindowChanged) run(db,'UPDATE users SET token_version=COALESCE(token_version,0)+1 WHERE org_id=?',[updated.id]);
        let publicLinksRetired=0;
        if(serviceWindowChanged) {
          const at=Date.now();
          // If the service was not available, renewing it must not make an old
          // anonymous bearer link accessible again. Keep the approved evidence
          // and exact issuance history, invalidate the previous published share.
          // Normal active-to-active extensions do not retire public cards.
          if(previous.status!=='active' || updated.status!=='active' || orgServiceError(previous,at) || orgServiceError(updated,at)) {
            publicLinksRetired=Number(run(db,`UPDATE public_work_shares SET status='revoked',token_digest=NULL,revoked_at=?,revoked_by=?,
              revocation_reason='机构合同服务期限已变更，历史公开链接不自动恢复',revision=revision+1
              WHERE org_id=? AND status='approved' AND token_digest IS NOT NULL`,[new Date(at).toISOString(),req.user.id,updated.id]).changes);
          }
        }
        auditAction(db,req,{action:'org.update',target_type:'org',target_id:updated.id,org_id:updated.id,detail:{previous_status:previous.status,status:updated.status,service_window_changed:serviceWindowChanged,seat_capacity_changed:capacityChanged,public_links_retired:publicLinksRetired}});
      },
      afterDelete(org,req) {
        run(db,'UPDATE users SET token_version=token_version+1 WHERE org_id=?',[org.id]);
        auditAction(db,req,{action:'org.close',target_type:'org',target_id:org.id,org_id:org.id});
      },
    },
  });

  app.post('/api/admin/orgs/:id/admins', { preHandler: admin }, async (req, reply) => {
    const org = row(db, 'SELECT * FROM orgs WHERE id = ?', [req.params.id]);
    if (!org) throw new HttpError(404, '机构不存在', 'not_found');
    const { phone, name, password } = req.body || {};
    const id=tx(db,()=>{
      validatePhone(phone);
      const expiry=Object.hasOwn(req.body||{},'account_expires_at')?normalizeAccountExpiry(req.body.account_expires_at):null;
      const candidate={phone,name:name || `${org.name} 管理员`,role:'org_admin',org_id:org.id,status:'active',account_expires_at:expiry,password_hash:passwordHash(password),must_change_password:1,created_at:now()};
      validateAccount(candidate);
      const id=insertRow(db,'users',candidate);
      auditAction(db,req,{action:'account.create',target_type:'user',target_id:id,org_id:org.id,detail:{role:'org_admin'}});
      return id;
    });
    return reply.code(201).send({ data: publicUser(row(db, 'SELECT * FROM users WHERE id = ?', [id])) });
  });

  app.get('/api/admin/orgs/:id/summary', { preHandler: admin }, async (req) => {
    const org = row(db, 'SELECT * FROM orgs WHERE id = ?', [req.params.id]);
    if (!org) throw new HttpError(404, '机构不存在', 'not_found');
    const n = (sql, p = [req.params.id]) => Number(row(db, sql, p).n);
    return {
      data: {
        org,
        entitlements:orgEntitlements(db,org),
        stats: {
          teachers: n("SELECT COUNT(*) AS n FROM users WHERE org_id = ? AND role = 'teacher' AND status NOT IN ('deleted')"),
          students: n("SELECT COUNT(*) AS n FROM users WHERE org_id = ? AND role = 'student' AND status NOT IN ('deleted')"),
          classes: n('SELECT COUNT(*) AS n FROM classes WHERE org_id = ?'),
          school_courses: n("SELECT COUNT(*) AS n FROM course_series WHERE org_id = ? AND source = 'school'"),
          published_works: n("SELECT COUNT(*) AS n FROM works WHERE org_id = ? AND status = 'published'"),
          usage_points: Number(row(db, 'SELECT COALESCE(SUM(points),0) AS n FROM usage_records WHERE org_id = ?', [req.params.id]).n),
        },
        ledger: rows(db, 'SELECT * FROM point_ledger WHERE org_id = ? ORDER BY id DESC LIMIT 10', [req.params.id]),
      },
    };
  });

  // ---------- 平台用户 / 管理员 / 登录日志 ----------
  registerCrud(app, db, {
    base: '/api/admin/users', table: 'users', preHandler: admin, atomic:true,
    allowed: ['phone','name','role','org_id','status','package_id','package_expire_at','valid_until','account_expires_at'],
    filters: ['role','org_id','status'], searchFields:['phone','name'], order:'id DESC',
    softDelete: () => ({status:'deleted',deleted_at:now()}),
    hooks: {
      beforeCreate(data,req) {
        const b=req.body||{};
        validatePhone(data.phone);
        data.status=data.status??'active'; data.org_id=data.org_id??null;
        data.account_expires_at=Object.hasOwn(b,'account_expires_at')?normalizeAccountExpiry(b.account_expires_at):null;
        if (data.org_id!=null) data.org_id=Number(data.org_id);
        validatePackageAccountFields(db,b,data,null,data.org_id);
        validateAccount(data);
        assertAccountSeatChange(db,null,data);
        data.password_hash=passwordHash(b.password);data.must_change_password=1;data.created_at=now();
        if (data.status==='deleted') data.deleted_at=now();
        return data;
      },
      beforeUpdate(data,req,existing) {
        if (Object.hasOwn(data,'org_id') && data.org_id!=null) data.org_id=Number(data.org_id);
        if (Object.hasOwn(data,'phone')) validatePhone(data.phone,existing.id);
        if(Object.hasOwn(req.body||{},'account_expires_at'))data.account_expires_at=normalizeAccountExpiry(req.body.account_expires_at);
        validatePackageAccountFields(db,req.body||{},data,existing,Object.hasOwn(data,'org_id')?data.org_id:existing.org_id);
        const next={...existing,...data};
        validateAccount(next);
        assertAdminPreserved(existing,next,req);
        // Cross-tenant transfer of an account with tenant-bound data requires a separate migration.
        const changedOrg=(next.org_id??null)!==(existing.org_id??null);
        const changedRole=next.role!==existing.role;
        if (changedOrg || changedRole) {
          const attached=row(db,`SELECT (EXISTS(SELECT 1 FROM classes WHERE teacher_id=?) OR
            EXISTS(SELECT 1 FROM class_members WHERE user_id=?) OR
            EXISTS(SELECT 1 FROM meetings WHERE opened_by=?) OR EXISTS(SELECT 1 FROM meeting_members WHERE user_id=?)) AS linked`,
            [existing.id,existing.id,existing.id,existing.id]);
          if (Number(attached.linked)) throw new HttpError(409,'账号已有班级或课堂关联，请先解除关联再更改角色或机构','linked_account');
          if (changedOrg && (row(db,'SELECT id FROM works WHERE user_id=? LIMIT 1',[existing.id]) ||
            row(db,'SELECT id FROM usage_records WHERE user_id=? LIMIT 1',[existing.id]) ||
            row(db,'SELECT id FROM student_orders WHERE student_id=? LIMIT 1',[existing.id]))) {
            throw new HttpError(409,'账号存在机构业务记录，不能直接跨机构迁移','linked_account');
          }
        }
        assertAccountSeatChange(db,existing,next);
        if (req.body?.password!==undefined){data.password_hash=passwordHash(req.body.password);data.must_change_password=1;}
        if (data.password_hash!==undefined || changedOrg || changedRole || next.status!==existing.status || next.phone!==existing.phone || next.account_expires_at!==existing.account_expires_at) data.token_version=Number(existing.token_version||0)+1;
        if (next.status==='deleted' && existing.status!=='deleted') data.deleted_at=now();
        else if (next.status!=='deleted' && existing.status==='deleted') data.deleted_at=null;
        return data;
      },
      beforeDelete(existing,req) {
        assertAdminPreserved(existing,{...existing,status:'deleted'},req);
        run(db,'UPDATE users SET token_version=token_version+1 WHERE id=?',[existing.id]);
        retireAuthTickets(db,existing.id);
      },
      afterCreate(created,req) {
        auditAction(db,req,{action:'account.create',target_type:'user',target_id:created.id,org_id:created.org_id,detail:{role:created.role,status:created.status}});
      },
      afterUpdate(updated,req,previous) {
        const retired=retireAccountExpiryCredentials(db,previous,updated,req.user.id);
        if(Number(updated.token_version||0)!==Number(previous.token_version||0))retireAuthTickets(db,updated.id);
        auditAction(db,req,{action:'account.update',target_type:'user',target_id:updated.id,org_id:updated.org_id,detail:{previous_role:previous.role,role:updated.role,previous_org:previous.org_id,org:updated.org_id,previous_status:previous.status,status:updated.status,credentials_changed:req.body?.password!==undefined,package_changed:updated.package_id!==previous.package_id||updated.package_expire_at!==previous.package_expire_at,...retired}});
      },
      afterDelete(existing,req) {
        auditAction(db,req,{action:'account.delete',target_type:'user',target_id:existing.id,org_id:existing.org_id,detail:{role:existing.role}});
      },
    },
  });
  registerCrud(app, db, {
    base:'/api/admin/permission-audit-logs',table:'permission_audit_logs',
    preHandler:guard(db,['platform_admin'],'audit.read'),readOnly:true,
    filters:['action','target_type','target_id','org_id','user_id','result','actor_role'],order:'id DESC',
  });
  // 以上通用 CRUD 响应会带 password_hash，下面统一在序列化层删除（preSerialization 见 app.js）

  registerCrud(app, db, {
    base: '/api/admin/login-logs', table: 'login_logs', preHandler: admin, readOnly: true,
    filters: ['result', 'role', 'org_id'], searchFields: ['phone', 'ip', 'reason'], order: 'id DESC',
  });

  registerCrud(app, db, {
    base: '/api/admin/ai-models', table: 'ai_models', preHandler: admin, atomic:true,
    allowed: ['name', 'provider', 'base_url', 'modality', 'input_price', 'output_price', 'price_per_call', 'currency', 'enabled', 'is_default'],
    filters: ['modality', 'enabled', 'provider'], searchFields: ['name', 'provider'], order: 'id ASC',
    hooks: {
      beforeCreate(data){
        if(['kaka-podcast','kaka-realtime'].includes(data.name)||data.modality==='realtime')throw new HttpError(400,'请使用固定能力管理入口','reserved_model');
        if(['kaka-code','kaka-vision','kaka-asr'].includes(data.name)||data.modality==='asr')throw new HttpError(400,'独立模型槽由系统管理，请使用独立配置入口','reserved_model');
      },
      beforeUpdate(data,req,existing){
        if(['kaka-chat','kaka-image','kaka-video','kaka-voice'].includes(existing.name) &&
           (data.name!==undefined && data.name!==existing.name || data.modality!==undefined && data.modality!==existing.modality))
          throw new HttpError(400,'固定能力名称与类型不能更改','reserved_model');
        if(['kaka-podcast','kaka-realtime'].includes(existing.name)||['kaka-podcast','kaka-realtime'].includes(data.name)||data.modality==='realtime')throw new HttpError(400,'请使用固定能力管理入口','reserved_model');
        if(existing.name==='kaka-asr'||data.name==='kaka-asr'||data.modality==='asr')throw new HttpError(400,'ASR 独立模型由专用入口管理','reserved_model');
        if(!['kaka-code','kaka-vision'].includes(existing.name)){
          if(['kaka-code','kaka-vision','kaka-asr'].includes(data.name)||data.modality==='asr')throw new HttpError(400,'独立模型槽名称不可占用','reserved_model');
          return;
        }
        for(const field of ['name','modality','provider','base_url'])if(data[field]!==undefined&&data[field]!==existing[field])throw new HttpError(400,'编程创作槽的真实模型绑定必须通过独立配置入口','reserved_model');
        if(data.enabled!==undefined){
          if(![true,false,0,1].includes(data.enabled))throw new HttpError(400,'启用状态不合法','invalid_enabled');
          if(Boolean(data.enabled)&&!existing.enabled)throw new HttpError(400,'请通过独立配置入口启用编程创作槽','reserved_model');
        }
        if(data.is_default!==undefined&&Boolean(data.is_default))throw new HttpError(400,'编程创作槽不能替代旧对话默认模型','reserved_model');
        if(data.price_per_call!==undefined&&Number(data.price_per_call)!==0)throw new HttpError(400,'编程创作槽按Token积分价格计费','invalid_price');
        for(const field of ['input_price','output_price'])if(data[field]!==undefined)validateCodePrice(data[field]);
      },
      beforeDelete(existing){if(['kaka-chat','kaka-image','kaka-video','kaka-voice','kaka-podcast','kaka-realtime','kaka-code','kaka-vision'].includes(existing.name))throw new HttpError(409,'独立模型槽不能删除，可在配置入口停用','reserved_model');},
      afterUpdate(updated,req) {
        if (updated.is_default) run(db, "UPDATE ai_models SET is_default = 0 WHERE id <> ? AND modality = ?", [updated.id, updated.modality]);
        auditAction(db,req,{action:'ai.model.update',target_type:'model',target_id:updated.id,detail:{enabled:Boolean(updated.enabled),is_default:Boolean(updated.is_default)}});
      },
      afterCreate(created,req) {
        if (created.is_default) run(db, "UPDATE ai_models SET is_default = 0 WHERE id <> ? AND modality = ?", [created.id, created.modality]);
        auditAction(db,req,{action:'ai.model.create',target_type:'model',target_id:created.id});
      },
      afterDelete(existing,req) {auditAction(db,req,{action:'ai.model.delete',target_type:'model',target_id:existing.id});},
    },
  });

  const asrAdmin=guard(db,['platform_admin'],'ai.manage');
  app.get('/api/admin/asr-config',{preHandler:asrAdmin,logLevel:'silent'},async()=>({data:publicAsrConfig(db)}));
  app.put('/api/admin/asr-config',{preHandler:asrAdmin,logLevel:'silent'},async req=>{
    const data=saveAsrConfig(db,req.body);
    auditAction(db,req,{action:'ai.asr.update',target_type:'asr_model',target_id:'kaka-asr',detail:{enabled:data.enabled,revision:data.revision,price_per_minute:data.price_per_minute}});
    return {data};
  });

  // ---------- 真实大模型供应商（DeepSeek / 豆包）配置 ----------
  // API Key 只接受写入；GET 永远只返回是否已配置与末四位提示。
  app.get('/api/admin/ai-acceptance', {preHandler:guard(db,['platform_admin'],'ai.manage')},async(_req,reply)=>{reply.header('Cache-Control','no-store');return {data:acceptanceSnapshot(db)};});
  app.post('/api/admin/ai-acceptance/plan', {preHandler:guard(db,['platform_admin'],'ai.manage')},async(req,reply)=>{reply.header('Cache-Control','no-store');return {data:acceptancePlan(db,req.body)};});
  app.get('/api/admin/ai-provider', { preHandler: admin }, async () => ({ data: publicProviderConfig(db) }));
  app.put('/api/admin/ai-provider', { preHandler: admin }, async (req) => {const data=saveProviderConfig(db,req.body||{}); auditAction(db,req,{action:'ai.provider.update',target_type:'provider'}); return {data};});
  app.post('/api/admin/ai-provider/test', { preHandler: admin }, async (req) => ({ data: await testProviderConnection(db, req.body?.provider) }));
  // 输入 Key 自动获取模型：只返回目录与建议映射，不落库、不记 Key。
  app.post('/api/admin/ai-provider/discover', { preHandler: admin }, async (req) => ({ data: await discoverProviderModels(db, req.body || {}) }));
  // 每个模型行直接保存真实供应商/上游模型；识别出的 Key 加密保存，空 Key 沿用同供应商已存凭据。
  app.put('/api/admin/ai-models/:id/integration', { preHandler: admin }, async (req) => {if(['kaka-asr','kaka-podcast','kaka-realtime'].includes(row(db,'SELECT name FROM ai_models WHERE id=?',[req.params.id])?.name))throw new HttpError(400,'请使用固定能力管理入口','reserved_model');const data=saveModelBinding(db,{...(req.body||{}),id:req.params.id}); auditAction(db,req,{action:'ai.model.update',target_type:'model',target_id:req.params.id}); return {data};});

  // ---------- 平台设置（计费系数 / 短信 / 支付模式等） ----------
  app.get('/api/admin/settings', { preHandler: admin }, async () => {
    const out = {};
    for (const r of rows(db, 'SELECT * FROM platform_settings')) if(!/^sms[._-]/i.test(r.key)) out[r.key] = parseJson(r.value_json, null);
    out['sms.mode']=publicSmsStatus().mode;
    return { data: out };
  });
  app.put('/api/admin/settings', { preHandler: admin }, async (req) => {
    const body = req.body || {};
    const data = body.settings && typeof body.settings === 'object' ? body.settings : body;
    if(Object.hasOwn(data,'access.rate_limit_default'))validateRateDefault(data['access.rate_limit_default']);
    if(Object.hasOwn(data,'billing.points_per_yuan')&&(!Number.isSafeInteger(data['billing.points_per_yuan'])||data['billing.points_per_yuan']<1||data['billing.points_per_yuan']>1000000))throw new HttpError(400,'每元兑换积分须为1–1000000整数','invalid_exchange_rate');
    for (const [k, v] of Object.entries(data)) {
      // ai.mode 由供应商配置（API Key / 启用状态）决定，禁止从通用设置绕过；密钥类字段也不能落明文。
      if (k === 'ai.mode' || /^sms[._-]/i.test(k) || /(api[_-]?key|secret|token)/i.test(k)) continue;
      run(db, `INSERT INTO platform_settings (key, value_json, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`, [k, JSON.stringify(v), now()]);
    }
    auditAction(db,req,{action:'platform.settings.update',target_type:'settings'});
    const out = {}; for (const r of rows(db, 'SELECT * FROM platform_settings')) if(!/^sms[._-]/i.test(r.key)) out[r.key] = parseJson(r.value_json, null);
    out['sms.mode']=publicSmsStatus().mode;
    return { data: out };
  });

  // ---------- 平台概览 ----------
  app.get('/api/admin/overview', { preHandler: admin }, async () => {
    const one = (sql, p = []) => row(db, sql, p);
    const usage = one('SELECT COALESCE(SUM(points),0) AS points, COUNT(*) AS calls FROM usage_records');
    return {
      data: {
        orgs: one("SELECT COUNT(*) AS total, SUM(CASE WHEN status='active' THEN 1 ELSE 0 END) AS active FROM orgs"),
        users: { total: one("SELECT COUNT(*) AS n FROM users WHERE status <> 'deleted'").n, ...Object.fromEntries(rows(db, "SELECT role, COUNT(*) AS n FROM users WHERE status <> 'deleted' GROUP BY role").map(r => [r.role, r.n])) },
        classes: one('SELECT COUNT(*) AS n FROM classes').n,
        courses: one('SELECT COUNT(*) AS n FROM course_series').n,
        plaza_pending: one("SELECT COUNT(*) AS n FROM course_series WHERE plaza_status = 'pending'").n,
        works: one("SELECT COUNT(*) AS n FROM works WHERE status = 'published'").n,
        hackathon_pending: one("SELECT COUNT(*) AS n FROM hackathon_submissions WHERE status = 'pending'").n,
        points: { balance_total: one('SELECT COALESCE(SUM(balance_points),0) AS n FROM orgs').n, usage_points: usage.points, calls: usage.calls, recharge_total: one("SELECT COALESCE(SUM(amount),0) AS n FROM recharge_orders WHERE status='paid'").n },
        logins_today: one("SELECT COUNT(*) AS n FROM login_logs WHERE result='success' AND date(created_at) = date('now')").n,
        recent_logins: rows(db, 'SELECT * FROM login_logs ORDER BY id DESC LIMIT 8'),
      },
    };
  });

  // ---------- 平台作品库 / 下架 ----------
  registerCrud(app, db, {
    base: '/api/admin/works', table: 'works', preHandler: admin, readOnly: true,
    filters: ['status', 'kind', 'org_id'], searchFields: ['title', 'description'], order: 'id DESC',
  });
  app.post('/api/admin/works/:id/takedown', { preHandler: admin }, async (req) => {
    const w = row(db, 'SELECT * FROM works WHERE id = ?', [req.params.id]);
    if (!w) throw new HttpError(404, '作品不存在', 'not_found');
    if (w.status !== 'published') throw new HttpError(409, '仅已发布作品可下架', 'invalid_state');
    tx(db,()=>{
      run(db, "UPDATE works SET status = 'taken_down', takedown_reason = ?, updated_at = ? WHERE id = ?", [req.body?.reason || '平台审核下架', now(), w.id]);
      auditAction(db,req,{action:'work.takedown',target_type:'work',target_id:w.id,org_id:w.org_id});
    });
    return { data: row(db, 'SELECT * FROM works WHERE id = ?', [w.id]) };
  });
  app.post('/api/admin/works/:id/restore', { preHandler: admin }, async (req) => {
    const w = row(db, 'SELECT * FROM works WHERE id = ?', [req.params.id]);
    if (!w) throw new HttpError(404, '作品不存在', 'not_found');
    if (w.status !== 'taken_down') throw new HttpError(409, '仅已下架作品可恢复', 'invalid_state');
    tx(db,()=>{
      run(db, "UPDATE works SET status = 'published', takedown_reason = NULL, updated_at = ? WHERE id = ?", [now(), w.id]);
      auditAction(db,req,{action:'work.restore',target_type:'work',target_id:w.id,org_id:w.org_id});
    });
    return { data: row(db, 'SELECT * FROM works WHERE id = ?', [w.id]) };
  });

  // ---------- 黑客松审核 ----------
  registerCrud(app, db, {
    base: '/api/admin/hackathon-submissions', table: 'hackathon_submissions', preHandler: admin, readOnly: true,
    filters: ['status', 'org_id'], searchFields: ['title'], order: 'id DESC',
  });
  app.post('/api/admin/hackathon-submissions/:id/review', { preHandler: admin }, async (req) => {
    const s = row(db, 'SELECT * FROM hackathon_submissions WHERE id = ?', [req.params.id]);
    if (!s) throw new HttpError(404, '提交记录不存在', 'not_found');
    if (s.status !== 'pending') throw new HttpError(409, '该提交已审核', 'already_reviewed');
    const action = req.body?.action;
    if (!['approve', 'reject'].includes(action)) throw new HttpError(400, 'action 仅支持 approve / reject', 'invalid_action');
    tx(db, () => {
      let points = 0;
      if (action === 'approve') {
        const setting = row(db, 'SELECT * FROM hackathon_settings WHERE org_id = ?', [s.org_id]);
        points = Number(req.body?.points_awarded ?? setting?.reward_points ?? 0);
        if (points > 0) addPoints(db, s.org_id, { userId: s.user_id, kind: 'hackathon_reward', points, note: `黑客松获奖：${s.title}`, refType: 'hackathon_submission', refId: s.id });
      }
      run(db, 'UPDATE hackathon_submissions SET status = ?, review_note = ?, points_awarded = ?, reviewed_at = ? WHERE id = ?', [action === 'approve' ? 'approved' : 'rejected', req.body?.note || '', points, now(), s.id]);
      auditAction(db,req,{action:'hackathon.review',target_type:'submission',target_id:s.id,org_id:s.org_id,detail:{decision:action,points_awarded:points}});
    });
    return { data: row(db, 'SELECT * FROM hackathon_submissions WHERE id = ?', [s.id]) };
  });

  // ---------- 通用经营资源 ----------
  registerCrud(app, db, { base: '/api/admin/material-categories', table: 'material_categories', preHandler: guard(db,['platform_admin'],'creative_material.manage'), allowed: ['name', 'sort'], searchFields: ['name'], order: 'sort ASC, id ASC', atomic:true, hooks:{validate(data,_req,existing){const name=data.name??existing?.name,sort=data.sort??existing?.sort??0;if(typeof name!=='string'||!name.trim()||name!==name.trim()||Array.from(name).length>120||/[\u0000-\u001f\u007f]/.test(name)||!Number.isSafeInteger(sort)||sort<0||sort>10000)throw new HttpError(400,'素材分类名称或顺序无效','material_category_invalid');},beforeDelete(existing){if(row(db,'SELECT id FROM creative_materials WHERE category_id=? LIMIT 1',[existing.id]))throw new HttpError(409,'该分类仍有素材，请先调整素材分类','material_category_in_use');}} });
  registerCrud(app, db, { base: '/api/admin/promo-materials', table: 'promo_materials', preHandler: admin, allowed: ['org_id', 'title', 'usage', 'cover', 'description', 'url', 'sort', 'downloads', 'status'], filters: ['status', 'org_id'], searchFields: ['title', 'usage'], order: 'sort ASC, id ASC', touch: true });

  registerCrud(app, db, { base: '/api/admin/teacher-trainings', table: 'teacher_trainings', preHandler: admin, allowed: ['org_id', 'title', 'description', 'cover', 'minutes', 'status', 'created_by'], filters: ['status', 'org_id'], searchFields: ['title'], touch: true });
  registerCrud(app, db, { base: '/api/admin/training-lessons', table: 'training_lessons', preHandler: admin, allowed: ['training_id', 'position', 'title', 'summary', 'minutes', 'resource_url'], filters: ['training_id'], searchFields: ['title'], order: 'position ASC, id ASC' });

  registerCrud(app, db, { base: '/api/admin/access-events', table: 'access_events', preHandler: admin, readOnly: true, filters: ['kind', 'org_id', 'region'], searchFields: ['detail', 'ip'], order: 'id DESC' });
  app.get('/api/admin/rate-limits/policy',{preHandler:admin},async()=>({data:ratePolicy(db)}));
  app.get('/api/admin/rate-limits/effective',{preHandler:admin},async req=>{
    const raw=req.query?.org_id;
    if(typeof raw!=='string'||!/^[1-9][0-9]{0,15}$/.test(raw)||!Number.isSafeInteger(Number(raw))||Object.keys(req.query||{}).some(k=>k!=='org_id'))throw new HttpError(400,'请选择有效机构','invalid_org');
    return {data:effectiveRatePolicy(db,Number(raw))};
  });
  registerCrud(app,db,{base:'/api/admin/rate-limits',table:'rate_limits',preHandler:admin,atomic:true,
    allowed:['org_id','scope','max_per_minute','enabled'],filters:['org_id','enabled'],searchFields:['scope'],
    hooks:{present:r=>presentRateRule(db,r),validate(data,req,existing){validateRateRule(db,req.body||{},data,existing);},
      afterCreate(r,req){auditAction(db,req,{action:'org.rate_limit.create',target_type:'rate_limit',target_id:r.id,org_id:r.org_id,detail:{scope:canonicalRateScope(r.scope),max_per_minute:r.max_per_minute,enabled:r.enabled===1}});},
      afterUpdate(r,req){auditAction(db,req,{action:'org.rate_limit.update',target_type:'rate_limit',target_id:r.id,org_id:r.org_id,detail:{scope:canonicalRateScope(r.scope),max_per_minute:r.max_per_minute,enabled:r.enabled===1}});},
      afterDelete(r,req){auditAction(db,req,{action:'org.rate_limit.delete',target_type:'rate_limit',target_id:r.id,org_id:r.org_id,detail:{scope:canonicalRateScope(r.scope)}});}}
  });
  registerCrud(app, db, { base: '/api/admin/usage-records', table: 'usage_records', preHandler: admin, readOnly: true, filters: ['org_id', 'modality', 'model'], order: 'id DESC' });
  registerCrud(app, db, { base: '/api/admin/student-orders', table: 'student_orders', preHandler: admin, readOnly: true, filters: ['org_id', 'status', 'kind'], searchFields: ['note'], order: 'id DESC' });
  app.get('/api/admin/billing-packages/model-options',{preHandler:admin},async()=>({data:packageModelOptions(db)}));
  registerCrud(app,db,{base:'/api/admin/billing-packages',table:'billing_packages',preHandler:admin,atomic:true,
    allowed:['org_id','name','monthly_points','monthly_price','features_json','allowed_models','sort','active'],filters:['org_id','active'],searchFields:['name'],order:'sort ASC,id ASC',
    hooks:{present:p=>presentPackage(db,p),validate(data,req,existing){
      const raw=req.body||{},orgId=Object.hasOwn(raw,'org_id')?raw.org_id:existing?.org_id;
      validatePackageMetadata(db,raw,data,existing,orgId);
    },beforeDelete(p){assertPackageNotReferenced(db,p.id);},
    afterCreate(p,req){auditAction(db,req,{action:'billing.package.create',target_type:'billing_package',target_id:p.id,org_id:p.org_id});},
    afterUpdate(p,req){auditAction(db,req,{action:'billing.package.update',target_type:'billing_package',target_id:p.id,org_id:p.org_id});},
    afterDelete(p,req){auditAction(db,req,{action:'billing.package.delete',target_type:'billing_package',target_id:p.id,org_id:p.org_id});}}
  });
  // hackathon_settings 以 org_id 为主键（没有 id 列），不能用通用 CRUD 的 /:id 与 ORDER BY id
  app.get('/api/admin/hackathon-settings', { preHandler: admin }, async (req) => {
    const orgId = req.query?.org_id ? Number(req.query.org_id) : null;
    const list = orgId
      ? rows(db, 'SELECT * FROM hackathon_settings WHERE org_id = ?', [orgId])
      : rows(db, 'SELECT * FROM hackathon_settings ORDER BY org_id ASC');
    return { data: list };
  });
  app.put('/api/admin/hackathon-settings/:orgId', { preHandler: admin }, async (req) => {
    const orgId = Number(req.params.orgId);
    const s = row(db, 'SELECT * FROM hackathon_settings WHERE org_id = ?', [orgId]);
    if (!s) throw new HttpError(404, '该机构尚未开启黑客松设置', 'not_found');
    const b = req.body || {};
    run(db, 'UPDATE hackathon_settings SET season = ?, reward_points = ?, student_entry_enabled = ?, status = ?, updated_at = ? WHERE org_id = ?', [
      b.season ?? s.season, Math.max(0, Number(b.reward_points ?? s.reward_points) || 0),
      b.student_entry_enabled === undefined ? s.student_entry_enabled : boolInt(b.student_entry_enabled), b.status ?? s.status, now(), orgId,
    ]);
    return { data: row(db, 'SELECT * FROM hackathon_settings WHERE org_id = ?', [orgId]) };
  });

  // ---------- 站内信（平台广播） ----------
  registerCrud(app, db, { base: '/api/admin/inbox-messages', table: 'inbox_messages', preHandler: admin, allowed: ['user_id', 'org_id', 'title', 'body', 'kind', 'read_at'], filters: ['org_id', 'kind', 'user_id'], searchFields: ['title', 'body'], order: 'id DESC' });
  app.post('/api/admin/inbox/broadcast', { preHandler: admin }, async (req, reply) => {
    const { org_ids, title, body, kind = 'system' } = req.body || {};
    if (!title || !body) throw new HttpError(400, '标题与正文不能为空', 'invalid_message');
    const targets = Array.isArray(org_ids) && org_ids.length ? org_ids.map(Number) : rows(db, "SELECT id FROM orgs WHERE status = 'active'").map(o => o.id);
    let inserted = 0;
    tx(db, () => {
      for (const oid of targets) {
        const admins = rows(db, "SELECT id FROM users WHERE org_id = ? AND role = 'org_admin' AND status = 'active'", [oid]);
        for (const a of admins) { insertRow(db, 'inbox_messages', { user_id: a.id, org_id: oid, title, body, kind, created_at: now() }); inserted++; }
      }
    });
    return reply.code(201).send({ inserted, org_ids: targets });
  });

  // ---------- 用量聚合 ----------
  app.get('/api/admin/usage/overview', { preHandler: admin }, async () => {
    return {
      data: {
        totals: row(db, 'SELECT COUNT(*) AS calls, COALESCE(SUM(points),0) AS points, COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens, COALESCE(SUM(upstream_cost),0) AS upstream_cost FROM usage_records'),
        by_modality: rows(db, 'SELECT modality, COUNT(*) AS calls, COALESCE(SUM(points),0) AS points FROM usage_records GROUP BY modality'),
        by_org: rows(db, 'SELECT u.org_id, o.name AS org_name, COUNT(*) AS calls, COALESCE(SUM(u.points),0) AS points FROM usage_records u LEFT JOIN orgs o ON o.id = u.org_id GROUP BY u.org_id ORDER BY points DESC'),
      },
    };
  });
}
