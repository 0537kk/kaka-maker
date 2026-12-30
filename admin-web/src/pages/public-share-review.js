// Share review renders only explicit anonymous copy and authenticated static PNG
// bytes from the review DTO. Never load an original work or an arbitrary URL.
const PNG_PREFIX='data:image/png;base64,';
const MAX_PNG_BYTES=5*1024*1024;
const MAX_PNG_DIMENSION=2048;
const SIGNATURE=[137,80,78,71,13,10,26,10];
const PNG_CHUNKS=new Set(['IHDR','PLTE','tRNS','gAMA','sRGB','cHRM','pHYs','sBIT','IDAT','IEND']);
const badPng=()=>new Error('静态 PNG 预览不满足安全格式要求。');
function crc32(bytes,start,end){
 let crc=0xffffffff;
 for(let i=start;i<end;i++){
  crc^=bytes[i];
  for(let b=0;b<8;b++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);
 }
 return (crc^0xffffffff)>>>0;
}
export function safePngPreview(value){
 if(typeof value!=='string')throw badPng();
 const source=value.startsWith(PNG_PREFIX)?value.slice(PNG_PREFIX.length):value;
 if(!source||source.length>Math.ceil(MAX_PNG_BYTES/3)*4||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(source))throw badPng();
 let bytes;try{bytes=Uint8Array.from(atob(source),c=>c.charCodeAt(0));}catch{throw badPng();}
 if(bytes.length<45||bytes.length>MAX_PNG_BYTES||!SIGNATURE.every((b,i)=>bytes[i]===b))throw badPng();
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);let at=8,width=0,height=0,foundData=false,finished=false,first=true;
 while(at+12<=bytes.length){
  const length=view.getUint32(at),end=at+12+length;
  if(end>bytes.length)throw badPng();
  const type=String.fromCharCode(...bytes.subarray(at+4,at+8));
  if(!PNG_CHUNKS.has(type)||view.getUint32(at+8+length)!==crc32(bytes,at+4,at+8+length))throw badPng();
  if(first){
   if(type!=='IHDR'||length!==13)throw badPng();
   width=view.getUint32(at+8);height=view.getUint32(at+12);
   if(!width||!height||width>MAX_PNG_DIMENSION||height>MAX_PNG_DIMENSION||width*height>MAX_PNG_DIMENSION**2||bytes[at+16]!==8||bytes[at+18]!==0||bytes[at+19]!==0||bytes[at+20]!==0)throw badPng();
   first=false;
  } else if(type==='IHDR')throw badPng();
  if(type==='IDAT')foundData=true;
  if(type==='IEND'){if(length!==0||end!==bytes.length||!foundData)throw badPng();finished=true;break;}
  at=end;
 }
 if(!finished)throw badPng();
 return {src:PNG_PREFIX+source,width,height,bytes:bytes.length};
}

import {can} from '../permissions.js';
const HASH=/^[a-f0-9]{64}$/i;
const id=value=>{const n=Number(value);return ['number','string'].includes(typeof value)&&Number.isSafeInteger(n)&&n>0?n:null;};
const version=value=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:null;
const text=(value,max)=>typeof value==='string'?(max?value.slice(0,max):value):'';
const bool=value=>value===true||value===1;
const STATUS=['pending','approved','rejected','revoked'];
const LINK=['not_issued','active','expired','unavailable'];
export const SHARE_STATUS_LABEL={pending:'待审核',approved:'已批准',rejected:'已驳回',revoked:'已撤销'};
export const SHARE_LINK_LABEL={not_issued:'尚未签发链接',active:'链接有效',expired:'链接已过期',unavailable:'链接不可用'};
export function publicShareAccess(user,scope){
 if(!id(user?.id)||user.status!=='active')return false;
 if(scope==='admin')return user.role==='platform_admin'&&user.org_id==null&&can(user,'public_share.supervise');
 return scope==='org'&&user.role==='org_admin'&&id(user.org_id)!==null&&id(user.org?.id)===id(user.org_id)&&user.org?.status==='active'&&can(user,'public_share.review');
}
export function publicShareSessionKey(user,scope){return [scope,user?.id??'',user?.org_id??'',user?.role??'',publicShareAccess(user,scope)].join('|');}
export function normalizePublicShare(user,scope,r){
 if(!publicShareAccess(user,scope)||!id(r?.id)||!id(r.org_id)||!id(r.owner_id)||!id(r.work_id)||!id(r.revision_id)||!id(r.revision_number)||version(r.revision)===null||
  !HASH.test(r.snapshot_hash||'')||!STATUS.includes(r.status)||!LINK.includes(r.link_state)||
  !['student','teacher','org_admin'].includes(r.owner_role)||typeof r.title!=='string'||typeof r.description!=='string')return null;
 if(scope==='org'&&id(r.org_id)!==id(user.org_id))return null;
 const hasImage=bool(r.has_image);
 if(hasImage&&!HASH.test(r.image_hash||''))return null;
 const confirmations=Object.fromEntries(['public_content','authorized_content','image_rights','copyright','image_from_work'].map(k=>[k,r.confirmations?.[k]===true]));
 return {id:id(r.id),orgId:id(r.org_id),ownerId:id(r.owner_id),ownerRole:r.owner_role,workId:id(r.work_id),revisionId:id(r.revision_id),revisionNumber:id(r.revision_number),
  snapshotHash:r.snapshot_hash.toLowerCase(),title:r.title,description:r.description,hasImage,imageHash:hasImage?r.image_hash.toLowerCase():null,
  status:r.status,revision:r.revision,requestedAt:text(r.requested_at,80),reviewedAt:text(r.reviewed_at,80),reviewReason:text(r.review_reason,200),
  revokedAt:text(r.revoked_at,80),revocationReason:text(r.revocation_reason,200),expiresAt:text(r.expires_at,80),linkState:r.link_state,
  canReview:scope==='org'&&r.can_review===true&&r.status==='pending'&&id(r.owner_id)!==id(user.id),
  canRevoke:r.can_revoke===true,authorConfirmations:confirmations,scope};
}
export function publicShareStatus(row){return {label:SHARE_STATUS_LABEL[row?.status]||'状态待确认',tone:row?.status==='approved'?'green':row?.status==='pending'?'amber':row?.status==='revoked'||row?.status==='rejected'?'red':'gray'};}
export function publicShareLinkStatus(row){
 const elapsed=row?.linkState==='active'&&row.expiresAt&&Number.isFinite(Date.parse(row.expiresAt))&&Date.parse(row.expiresAt)<=Date.now();
 return {label:elapsed?'有效期已到 · 待刷新':SHARE_LINK_LABEL[row?.linkState]||'链接状态待确认',
  tone:elapsed?'amber':row?.linkState==='active'?'green':row?.linkState==='expired'||row?.linkState==='unavailable'?'red':'gray'};
}
function reviewable(user,row){
 if(!publicShareAccess(user,'org')||row?.scope!=='org'||id(row.orgId)!==id(user.org_id)||id(row.ownerId)===id(user.id)||!row.canReview||row.status!=='pending'||version(row.revision)===null)throw new Error('当前账号或分享状态没有审核权限。');
}
export function buildApproval(user,row,checks){
 reviewable(user,row);
 if(!HASH.test(row.snapshotHash||'')||!id(row.revisionId))throw new Error('未能确认精确分享版本。');
 if(!row.authorConfirmations?.public_content||!row.authorConfirmations.authorized_content||!row.authorConfirmations.image_rights||!row.authorConfirmations.copyright||
   row.hasImage&&!row.authorConfirmations.image_from_work)throw new Error('提交人的安全内容或权利声明不完整，不能批准。');
 if(!checks?.previewReady||!checks.reviewed||!checks.authorization||!checks.rights||!checks.privacy)throw new Error('请确认已经查看精确版本和全部拟公开内容、静态预览及人工审核声明。');
 return {revision:row.revision,status:'approved',confirm_public_safe:true};
}
function reason(value){
 if(typeof value!=='string'||!value.trim()||value.trim().length>200)throw new Error('请填写 1–200 字的处理理由。');
 return value.trim();
}
export function buildRejection(user,row,value){
 reviewable(user,row);return {revision:row.revision,status:'rejected',reason:reason(value)};
}
export function buildRevocation(user,row,value){
 if(!publicShareAccess(user,row?.scope)||!row?.canRevoke||row.scope==='org'&&id(row.orgId)!==id(user.org_id))throw new Error('当前账号或分享状态没有撤销权限。');
 return {reason:reason(value)};
}
const base=scope=>{if(!['admin','org'].includes(scope))throw new Error('未知分享审核范围');return '/'+scope+'/public-shares';};
export function publicShareListPath(scope,{status='all',orgId='',page=1}={}){
 const q=new URLSearchParams();
 if(scope==='org')q.set('scope','review');
 q.set('status',['all',...STATUS].includes(status)?status:'all');
 if(scope==='admin'&&id(orgId))q.set('org_id',String(id(orgId)));
 q.set('page',String(Math.max(1,Math.trunc(Number(page)||1))));q.set('page_size','20');
 return base(scope)+'?'+q;
}
export function publicSharePath(scope,shareId){if(!id(shareId))throw new Error('无效分享编号');return base(scope)+'/'+id(shareId);}
export function publicShareError(error){
 if(error?.status===409)return '分享申请或固定版本已变化，请刷新后重新审核。';
 if(error?.status===403||error?.status===404)return '分享申请不存在或当前账号无权查看。';
 if(error?.status===401)return '登录状态已失效，请重新登录。';
 return error?.message||'操作未完成，请刷新后再试。';
}
export async function safePngResponse(response,expectedHash){
 if(!response||typeof response.arrayBuffer!=='function'||String(response.headers?.get('content-type')||'').split(';')[0].trim().toLowerCase()!=='image/png'||!HASH.test(expectedHash||''))throw badPng();
 const length=Number(response.headers?.get('content-length')||0);if(length>MAX_PNG_BYTES)throw badPng();
 const bytes=new Uint8Array(await response.arrayBuffer());if(bytes.length>MAX_PNG_BYTES)throw badPng();
 // Convert bounded validated binary bytes, never echo an arbitrary URL.
 let binary='';for(let at=0;at<bytes.length;at+=8192)binary+=String.fromCharCode(...bytes.subarray(at,at+8192));
 const preview=safePngPreview(btoa(binary));
 let hashVerified=false;
 if(globalThis.crypto?.subtle){
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  const actual=[...digest].map(b=>b.toString(16).padStart(2,'0')).join('');
  if(actual!==expectedHash.toLowerCase())throw new Error('拟公开 PNG 与服务端固定图片哈希不一致，请刷新后重新审核。');
  hashVerified=true;
 }
 return {...preview,hashVerified};
}
