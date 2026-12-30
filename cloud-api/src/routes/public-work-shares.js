import {assertStudentConsent,studentConsentGranted,expireStudentConsents} from '../student-protection.js';
// Explicitly approved static public cards, not a public route to cloud source files.
import crypto from 'node:crypto';
import {row,rows,run,tx,updateRow,now} from '../db.js';
import {guard} from '../auth.js';
import {secureInstitutionRequest} from '../institution-security.js';
import {HttpError} from '../crud.js';
import {auditAction} from '../permissions.js';
import {orgServiceError} from '../org-service-window.js';
import {accountExpiryError} from '../account-expiry.js';
import {validateVisionImage} from '../vision-input.js';
import {readRevisionFiles} from './works.js';

const O='/api/org/public-shares',A='/api/admin/public-shares';
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const states=['pending','approved','rejected','revoked'];
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
const isoNow=()=>new Date().toISOString();
const fail=(status,message,code)=>{throw new HttpError(status,message,code);};
const bad=(msg='参数不合法',code='invalid_input')=>fail(400,msg,code);
const denied=(msg='无权访问此分享')=>fail(403,msg,'forbidden');
const missing=(msg='分享或作品不存在')=>fail(404,msg,'not_found');
const conflict=(msg='当前分享状态不允许此操作',code='invalid_state')=>fail(409,msg,code);
const object=x=>Boolean(x&&typeof x==='object'&&!Array.isArray(x));
const fields=(x,keys)=>{if(!object(x)||Object.keys(x).some(k=>!keys.includes(k)))bad();};
const int=(v,what='编号')=>{if(!Number.isSafeInteger(v)||v<1)bad(what+'不合法');return v;};
const urlId=(v,what='编号')=>{if(typeof v!=='string'||!(/^[1-9][0-9]*$/).test(v))bad(what+'不合法');return int(Number(v),what);};
const plain=(v,max,required=false)=>{
  if(v===undefined&&!required)return '';
  if(typeof v!=='string'||v.length>max||required&&!v.trim())bad('展示文字不合法或超长');
  const s=v.trim();
  if(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(s))bad('展示文字包含不合法控制字符');
  return s;
};
const normalized=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/\s+/g,'');
const escape=s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const headers=(reply)=>{
  reply.headers({'Cache-Control':'no-store, max-age=0, private','Pragma':'no-cache','X-Robots-Tag':'noindex, nofollow, noarchive',
    'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',
    'Cross-Origin-Resource-Policy':'same-origin','Permissions-Policy':'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy':"default-src 'none'; script-src 'none'; img-src 'self'; style-src 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'"});
  return reply;
};
const noStore=reply=>reply.header('Cache-Control','no-store, max-age=0, private');
function validateDisplay(title,description,owner,organization,cls){
  const joined=title+'\n'+description,clean=joined.normalize('NFKC');
  // Never turn submitted data into links or expose standard personal identifiers.
  if(/(?:[a-z][a-z0-9+.-]*:\/\/|www\.|(?:javascript|mailto|data|file):|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b(?:[a-z0-9-]+\.)+(?:[a-z]{2,63})\b|(?:^|[^\d])1[3-9]\d{9}(?:[^\d]|$)|\+\d[\d ()-]{7,}\d)/i.test(clean)||
    /(?:^|[\s("'（【\[])(?:[a-z]:[\\/]|\\\\|~\/|(?:\.\.\/)+|\/)[^\s]+/i.test(clean))bad('公开展示不能包含外链、文件路径、联系方式','public_text_sensitive');
  const compact=normalized(clean);
  // Known identity metadata must never be copied into public fields. Human review
  // remains required; this is a deterministic guard, not a claim to recognize all PII.
  for(const v of [owner?.name,owner?.phone,organization?.name,cls?.name]){
    const s=normalized(v);
    if((/\p{Script=Han}/u.test(s)?s.length>=2:s.length>=3)&&compact.includes(s))bad('公开展示不能包含作者实名、联系方式、机构或班级名称','public_text_sensitive');
  }
}
const metaCols=`id,org_id,owner_id,owner_role,work_id,revision_id,revision_number,snapshot_hash,card_hash,title,description,
  image_hash,CASE WHEN image_png IS NULL THEN 0 ELSE 1 END has_image,public_content,guardian_permission,image_rights,copyright,image_from_work,
  status,revision,requested_at,reviewed_at,reviewed_by,review_reason,revoked_at,revoked_by,revocation_reason,token_digest,issued_at,expires_at`;
const snapshotHash=r=>digest(JSON.stringify([r.work_id,r.id,r.number,r.manifest_json,r.size_bytes,r.storage_dir,r.created_at]));
const cardHash=s=>digest(JSON.stringify([s.work_id,s.revision_id,s.snapshot_hash,s.title,s.description,s.image_hash??null,
  Number(s.public_content),Number(s.guardian_permission),Number(s.image_rights),Number(s.copyright),Number(s.image_from_work)]));
const hasImage=s=>s.has_image===1||s.image_png!=null;
function metadataValid(s){
  return Boolean(s.card_hash===cardHash(s)&&s.public_content===1&&s.guardian_permission===1&&s.image_rights===1&&s.copyright===1&&
    (hasImage(s)?s.image_from_work===1&&/^[a-f0-9]{64}$/.test(s.image_hash||''):s.image_from_work===0&&s.image_hash==null));
}
function bytesValid(s){
  if(!metadataValid(s))return false;
  if(!hasImage(s))return true;
  if(s.image_png==null)return false;
  const buf=Buffer.from(s.image_png);if(digest(buf)!==s.image_hash)return false;
  try{validateVisionImage('data:image/png;base64,'+buf.toString('base64'));return true;}catch{return false;}
}
function sourceFor(db,s){
  const w=row(db,'SELECT * FROM works WHERE id=?',[s.work_id]),u=row(db,'SELECT id,org_id,role,status,account_expires_at FROM users WHERE id=?',[s.owner_id]),
    org=row(db,'SELECT id,status,contract_start,contract_end FROM orgs WHERE id=?',[s.org_id]);
  if(!w||!u||!org||w.org_id!==s.org_id||w.user_id!==s.owner_id||u.org_id!==s.org_id||u.role!==s.owner_role||!['student','teacher','org_admin'].includes(u.role)||
    u.status!=='active'||accountExpiryError(u)||org.status!=='active'||orgServiceError(org)||w.status!=='published'||w.published_revision_id!==s.revision_id)return null;
  const r=row(db,'SELECT * FROM work_revisions WHERE id=? AND work_id=?',[s.revision_id,w.id]);
  if(!r||r.number!==s.revision_number||snapshotHash(r)!==s.snapshot_hash)return null;
  return r;
}
function ensureIntact(db,cloudDir,s){
  const r=sourceFor(db,s);if(!r||!bytesValid(s))conflict('原审核版本或展示卡片已变更，请重新申请','share_snapshot_unavailable');
  // Original source bytes are integrity-checked internally, never returned by share APIs.
  try{readRevisionFiles(cloudDir,r,{requireIntact:true});}catch{conflict('原发布快照不完整或不可用','share_snapshot_unavailable');}
}
const expired=s=>!Number.isFinite(Date.parse(s.expires_at))||Date.parse(s.expires_at)<=Date.now();
const validApproval=s=>Number.isSafeInteger(s.reviewed_by)&&s.reviewed_by>0&&s.reviewed_by!==s.owner_id&&Boolean(s.reviewed_at);
function validCurrent(db,s){return Boolean((s.owner_role!=='student'||studentConsentGranted(db,s.org_id,s.owner_id,'public_share'))&&sourceFor(db,s)&&metadataValid(s));}
function linkState(db,s){
  if(s.status==='revoked'||s.status==='rejected'||s.status==='approved'&&!validApproval(s)||!validCurrent(db,s))return 'unavailable';
  if(s.status!=='approved'||!s.token_digest)return 'not_issued';
  return expired(s)?'expired':'active';
}
function dto(db,req,s){
  const own=req.user?.id===s.owner_id&&req.user?.org_id===s.org_id,review=req.user?.role==='org_admin'&&req.user.org_id===s.org_id&&!own;
  const valid=validCurrent(db,s),link_state=linkState(db,s);
  return {id:s.id,org_id:s.org_id,owner_id:s.owner_id,owner_role:s.owner_role,work_id:s.work_id,revision_id:s.revision_id,revision_number:s.revision_number,snapshot_hash:s.snapshot_hash,
    title:s.title,description:s.description,has_image:hasImage(s),image_hash:s.image_hash,status:s.status,revision:s.revision,
    requested_at:s.requested_at,reviewed_at:s.reviewed_at,review_reason:s.review_reason,revoked_at:s.revoked_at,revocation_reason:s.revocation_reason,expires_at:s.expires_at,
    link_state,can_issue:Boolean(own&&s.status==='approved'&&valid&&validApproval(s)),can_review:Boolean(review&&s.status==='pending'&&valid),
    can_revoke:Boolean((own||review||req.user?.role==='platform_admin')&&['pending','approved'].includes(s.status)),
    confirmations:{public_content:Boolean(s.public_content),authorized_content:Boolean(s.guardian_permission),image_rights:Boolean(s.image_rights),copyright:Boolean(s.copyright),image_from_work:Boolean(s.image_from_work)}};
}
const audit=(db,req,action,s,detail={})=>auditAction(db,req,{action,target_type:'public_work_share',target_id:s.id,org_id:s.org_id,detail:{work_id:s.work_id,revision_id:s.revision_id,...detail}});
const loadMeta=(db,id)=>row(db,'SELECT '+metaCols+' FROM public_work_shares WHERE id=?',[id]);
function load(db,req,id,{full=false,ownerOnly=false}={}){
  const s=full?row(db,'SELECT * FROM public_work_shares WHERE id=?',[id]):loadMeta(db,id);if(!s)missing();
  if(req.user.role!=='platform_admin'&&s.org_id!==req.user.org_id)missing();
  if(ownerOnly&&(s.owner_id!==req.user.id||s.org_id!==req.user.org_id))denied('只能生成本人作品的分享链接');
  if(!ownerOnly&&req.user.role!=='platform_admin'&&req.user.role!=='org_admin'&&s.owner_id!==req.user.id)denied();
  return s;
}
function checkRev(s,b){int(b.revision,'操作版本号');if(s.revision!==b.revision)conflict('分享已有变更，请刷新重试','stale_revision');}
function html(s,token){
  const title=escape(s.title),description=escape(s.description);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><meta name="referrer" content="no-referrer"><title>${title}</title><style>
  *{box-sizing:border-box}body{margin:0;background:#f3f5fc;color:#19213b;font:16px/1.7 system-ui,sans-serif;padding:32px 16px}main{max-width:760px;margin:0 auto;background:#fff;padding:32px;border-radius:20px;box-shadow:0 10px 40px #19213b12}h1{line-height:1.25;overflow-wrap:anywhere}p{white-space:pre-wrap;overflow-wrap:anywhere}img{display:block;width:100%;height:auto;border-radius:12px}footer{margin-top:24px;font-size:13px;color:#667085}
  </style></head><body><main><div>创意作品 · 静态展示</div><h1>${title}</h1><p>${description}</p>${hasImage(s)?`<img src="/share/${token}/preview.png" alt="已审核的作品静态展示" referrerpolicy="no-referrer">`:''}<footer>此页面仅展示已审核的静态卡片，不包含原始作品文件或账号信息。</footer></main></body></html>`;
}
export default async function publicWorkShareRoutes(app,{db,cloudDir}){
  // Preserve the historical guardian_permission column and card hash proof;
  // the public API now declares authorized content, never online parent approval.
  const privateRoute={onRequest:secureInstitutionRequest,logLevel:'silent'};
  const ownerGuard=guard(db,['org_admin','teacher','student'],'public_share.manage');
  const orgReviewer=guard(db,['org_admin'],'public_share.review');
  const platformGuard=guard(db,['platform_admin'],'public_share.supervise');
  const revokeOrgGuard=guard(db,['org_admin','teacher','student'],'public_share.manage');
  const revokePlatformGuard=guard(db,['platform_admin'],'public_share.revoke');
  const listHandler=async(req,reply)=>{
    noStore(reply);const q=req.query||{},platform=req.user.role==='platform_admin';
    const page=q.page===undefined?1:urlId(q.page,'页码'),page_size=q.page_size===undefined?20:Math.min(100,urlId(q.page_size,'每页数量')),offset=(page-1)*page_size;
    if(!Number.isSafeInteger(offset))bad('分页参数不合法');
    const where=[],args=[];
    if(!platform){
      where.push('org_id=?');args.push(req.user.org_id);
      if(q.scope==='review'){if(req.user.role!=='org_admin')denied();}
      else if(q.scope===undefined||q.scope==='mine'){where.push('owner_id=?');args.push(req.user.id);}
      else bad('分享列表范围不合法');
    }else if(q.org_id!==undefined&&q.org_id!=='all'){where.push('org_id=?');args.push(urlId(q.org_id,'机构编号'));}
    if(q.status!==undefined&&q.status!=='all'){if(!states.includes(q.status))bad('分享状态不合法');where.push('status=?');args.push(q.status);}
    if(q.work_id!==undefined){where.push('work_id=?');args.push(urlId(q.work_id,'作品编号'));}
    const clause=where.length?' WHERE '+where.join(' AND '):'';
    const total=Number(row(db,'SELECT COUNT(*) n FROM public_work_shares'+clause,args).n);
    return {data:rows(db,'SELECT '+metaCols+' FROM public_work_shares'+clause+' ORDER BY id DESC LIMIT ? OFFSET ?',[...args,page_size,offset]).map(s=>dto(db,req,s)),total,page,page_size};
  };
  app.get(O,{...privateRoute,preHandler:ownerGuard},listHandler);app.get(A,{...privateRoute,preHandler:platformGuard},listHandler);
  const detail=async(req,reply)=>{noStore(reply);return {data:dto(db,req,load(db,req,urlId(req.params.id,'分享编号')))};};
  app.get(O+'/:id',{...privateRoute,preHandler:ownerGuard},detail);app.get(A+'/:id',{...privateRoute,preHandler:platformGuard},detail);
  const preview=async(req,reply)=>{
    headers(reply);const s=load(db,req,urlId(req.params.id,'分享编号'),{full:true});
    if(s.image_png==null)missing('未提供展示图片');
    if(!bytesValid(s))conflict('展示图片已变更或损坏','share_snapshot_unavailable');
    return reply.type('image/png').send(Buffer.from(s.image_png));
  };
  app.get(O+'/:id/preview.png',{...privateRoute,preHandler:ownerGuard},preview);app.get(A+'/:id/preview.png',{...privateRoute,preHandler:platformGuard},preview);

  app.post(O,{...privateRoute,preHandler:ownerGuard,bodyLimit:8*1024*1024},async(req,reply)=>{
    noStore(reply);const b=req.body;
    fields(b,['work_id','revision_id','title','description','image_data_uri','confirm_public_content','confirm_authorized_content','confirm_image_rights','confirm_copyright','confirm_image_from_work']);
    const workId=int(b.work_id,'作品编号'),revId=int(b.revision_id,'发布版本编号');
    for(const field of ['confirm_public_content','confirm_authorized_content','confirm_image_rights','confirm_copyright'])
      if(b[field]!==true)bad('请明确确认公开内容、所需机构使用授权及肖像版权声明（如不涉及也需确认）','share_confirmation_required');
    if(req.user.role==='student')assertStudentConsent(db,req.user.org_id,req.user.id,'public_share');
    const title=plain(b.title,80,true),description=plain(b.description,400);
    let image=null,imageHash=null;
    if(b.image_data_uri!==undefined&&b.image_data_uri!==null&&b.image_data_uri!==''){
      if(b.confirm_image_from_work!==true)bad('请确认这张静态展示图对应本次已发布作品版本','share_confirmation_required');
      validateVisionImage(b.image_data_uri);
      image=Buffer.from(b.image_data_uri.slice('data:image/png;base64,'.length),'base64');imageHash=digest(image);
    }else if(b.confirm_image_from_work===true)bad('没有提供需确认的展示图片');
    const s=tx(db,()=>{
      const w=row(db,'SELECT * FROM works WHERE id=? AND org_id=?',[workId,req.user.org_id]);if(!w)missing();
      if(w.user_id!==req.user.id)denied('只能分享本人作品');
      if(req.user.role==='student')assertStudentConsent(db,w.org_id,w.user_id,'public_share');
      if(w.status!=='published'||w.published_revision_id!==revId)conflict('仅可以提交已经社区发布的精确作品版本','share_publication_required');
      const r=row(db,'SELECT * FROM work_revisions WHERE id=? AND work_id=?',[revId,w.id]);if(!r)conflict('发布快照不存在','share_snapshot_unavailable');
      const organization=row(db,'SELECT name FROM orgs WHERE id=?',[req.user.org_id]),cls=w.class_id?row(db,'SELECT name FROM classes WHERE id=? AND org_id=?',[w.class_id,w.org_id]):null;
      validateDisplay(title,description,req.user,organization,cls);
      if(row(db,"SELECT id FROM public_work_shares WHERE work_id=? AND status IN ('pending','approved')",[workId]))conflict('已有待审核或已批准分享，请先撤销旧申请','share_request_exists');
      const item={org_id:w.org_id,owner_id:w.user_id,owner_role:req.user.role,work_id:w.id,revision_id:r.id,revision_number:r.number,snapshot_hash:snapshotHash(r),title,description,image_png:image,image_hash:imageHash,public_content:1,guardian_permission:1,image_rights:1,copyright:1,image_from_work:image?1:0};
      item.card_hash=cardHash(item);ensureIntact(db,cloudDir,item);
      const id=Number(run(db,`INSERT INTO public_work_shares(org_id,owner_id,owner_role,work_id,revision_id,revision_number,snapshot_hash,card_hash,title,description,image_png,image_hash,public_content,guardian_permission,image_rights,copyright,image_from_work,requested_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,[item.org_id,item.owner_id,item.owner_role,item.work_id,item.revision_id,item.revision_number,item.snapshot_hash,item.card_hash,title,description,image,imageHash,1,1,1,1,item.image_from_work,isoNow()]).lastInsertRowid);
      const result=loadMeta(db,id);audit(db,req,'public_share.request',result,{has_image:Boolean(image)});return dto(db,req,result);
    });
    return reply.code(201).send({data:s});
  });
  app.put(O+'/:id/review',{...privateRoute,preHandler:orgReviewer},async(req,reply)=>{
    noStore(reply);
    if(req.body?.status==='approved'){const prior=load(db,req,urlId(req.params.id,'分享编号'));if(prior.owner_role==='student')assertStudentConsent(db,prior.org_id,prior.owner_id,'public_share');}
    return tx(db,()=>{
      const s=load(db,req,urlId(req.params.id,'分享编号'),{full:true}),b=req.body;
      fields(b,['revision','status','confirm_public_safe','reason']);checkRev(s,b);
      if(s.owner_id===req.user.id)denied('分享申请必须由另一名本机构管理员审核');
      if(s.status!=='pending')conflict('仅待审核的申请可审核');
      if(!['approved','rejected'].includes(b.status))bad('审核状态不合法');
      const reason=plain(b.reason,200,b.status==='rejected');
      if(b.status==='approved'){
        if(b.confirm_public_safe!==true)bad('请明确核对静态卡片的隐私与授权声明','share_review_confirmation_required');
        if(s.owner_role==='student')assertStudentConsent(db,s.org_id,s.owner_id,'public_share');
        ensureIntact(db,cloudDir,s);
      }
      updateRow(db,'public_work_shares',s.id,{status:b.status,reviewed_at:isoNow(),reviewed_by:req.user.id,review_reason:reason||null,revision:s.revision+1});
      const next=loadMeta(db,s.id);audit(db,req,'public_share.review',next,{status:b.status,revision:next.revision});return {data:dto(db,req,next)};
    });
  });
  app.post(O+'/:id/issue',{...privateRoute,preHandler:ownerGuard},async(req,reply)=>{
    noStore(reply);
    const prior=load(db,req,urlId(req.params.id,'分享编号'),{ownerOnly:true});if(prior.owner_role==='student')assertStudentConsent(db,prior.org_id,prior.owner_id,'public_share');
    return tx(db,()=>{
      const s=load(db,req,urlId(req.params.id,'分享编号'),{full:true,ownerOnly:true}),b=req.body;
      fields(b,['revision','days','confirm_public_share','rotate_existing']);checkRev(s,b);
      if(b.confirm_public_share!==true)bad('请明确确认生成可匿名访问的限期链接','share_confirmation_required');
      const days=int(b.days,'有效天数');if(days>30)bad('分享链接有效期须为1至30天');
      if(b.rotate_existing!==undefined&&typeof b.rotate_existing!=='boolean')bad('轮换选择不合法');
      if(s.owner_role==='student')assertStudentConsent(db,s.org_id,s.owner_id,'public_share');
      if(s.status!=='approved'||!validApproval(s))conflict('分享尚未获得独立审核批准');
      ensureIntact(db,cloudDir,s);
      if(s.token_digest&&!expired(s)&&b.rotate_existing!==true)conflict('已有有效链接，如需生成新链接请明确轮换旧链接','share_link_already_active');
      const token=crypto.randomBytes(32).toString('base64url'),issued=isoNow(),expires=new Date(Date.now()+days*86400000).toISOString();
      updateRow(db,'public_work_shares',s.id,{token_digest:digest(token),issued_at:issued,expires_at:expires,revision:s.revision+1});
      const next=loadMeta(db,s.id);audit(db,req,s.token_digest?'public_share.rotate':'public_share.issue',next,{days,revision:next.revision});
      return {data:{...dto(db,req,next),public_path:'/share/'+token}};
    });
  });
  const revoke=async(req,reply)=>{
    noStore(reply);return tx(db,()=>{
      const s=load(db,req,urlId(req.params.id,'分享编号')),b=req.body||{};
      fields(b,['reason','revision']);
      const reason=plain(b.reason,200)||'分享已由授权账号撤销';
      if(s.status==='revoked'||s.status==='rejected')return {data:dto(db,req,s)};
      updateRow(db,'public_work_shares',s.id,{status:'revoked',revoked_at:isoNow(),revoked_by:req.user.id,revocation_reason:reason,revision:s.revision+1});
      const next=loadMeta(db,s.id);audit(db,req,'public_share.revoke',next);return {data:dto(db,req,next)};
    });
  };
  app.post(O+'/:id/revoke',{...privateRoute,preHandler:revokeOrgGuard},revoke);app.post(A+'/:id/revoke',{...privateRoute,preHandler:revokePlatformGuard},revoke);

  // Only these two static endpoints exist. No listing, original files, arbitrary
  // paths, scripts, redirects, or externally loaded assets are served.
  const opts={logLevel:'silent',config:{cors:false}};
  const publicError=(reply,status)=>headers(reply).code(status).type('text/plain; charset=utf-8').send(status===410?'该分享已失效或过期。':'该分享不存在。');
  function publicGet(req,reply,withImage){
    headers(reply);
    const token=req.params.token;
    if(typeof token!=='string'||!tokenPattern.test(token)||Object.keys(req.query||{}).length)return publicError(reply,404);
    const tokenHash=digest(token),hint=row(db,'SELECT org_id,owner_id,owner_role FROM public_work_shares WHERE token_digest=?',[tokenHash]);
    if(!hint)return publicError(reply,404);
    if(hint.owner_role==='student')expireStudentConsents(db,hint.org_id,hint.owner_id);
    // Reload the digest after expiry and use a single consistent read snapshot.
    // A simultaneous revoke/regrant can never revive a previously loaded token.
    db.exec('BEGIN');
    try{
      const s=withImage?row(db,'SELECT * FROM public_work_shares WHERE token_digest=?',[tokenHash]):row(db,'SELECT '+metaCols+' FROM public_work_shares WHERE token_digest=?',[tokenHash]);
      let result;
      if(!s||s.owner_role==='student'&&!studentConsentGranted(db,s.org_id,s.owner_id,'public_share'))result=publicError(reply,404);
      else if(s.status!=='approved'||!validApproval(s)||expired(s)||!validCurrent(db,s))result=publicError(reply,410);
      else if(withImage){
        if(!hasImage(s))result=publicError(reply,404);
        else if(!bytesValid(s))result=publicError(reply,410);
        else result=reply.type('image/png').send(Buffer.from(s.image_png));
      }else result=reply.type('text/html; charset=utf-8').send(html(s,token));
      db.exec('COMMIT');return result;
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  app.get('/share/:token',opts,(req,reply)=>publicGet(req,reply,false));
  app.get('/share/:token/preview.png',opts,(req,reply)=>publicGet(req,reply,true));
  app.get('/share',opts,(req,reply)=>publicError(reply,404));
  app.get('/share/*',opts,(req,reply)=>publicError(reply,404));
}
