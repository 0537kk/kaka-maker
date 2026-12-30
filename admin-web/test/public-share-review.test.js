import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {safePngPreview} from '../src/pages/public-share-review.js';
function crc(b){let c=0xffffffff;for(const v of b){c^=v;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;}
function chunk(type,data){const kind=Buffer.from(type),n=Buffer.alloc(4),checksum=Buffer.alloc(4);n.writeUInt32BE(data.length);checksum.writeUInt32BE(crc(Buffer.concat([kind,data])));return Buffer.concat([n,kind,data,checksum]);}
function png(extra=[]){const header=Buffer.alloc(13);header.writeUInt32BE(1);header.writeUInt32BE(1,4);header[8]=8;header[9]=6;return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),...extra,chunk('IDAT',zlib.deflateSync(Buffer.from([0,0,100,200,255]))),chunk('IEND',Buffer.alloc(0))]);}
test('share review accepts only bounded static PNG bytes, never any remote URL, SVG, HTML or animated/private metadata',()=>{
 const b=png(),base=b.toString('base64');const preview=safePngPreview(base);
 assert.equal(preview.src,'data:image/png;base64,'+base);assert.equal(preview.width,1);assert.equal(preview.height,1);
 assert.equal(safePngPreview('data:image/png;base64,'+base).src,preview.src);
 assert.throws(()=>safePngPreview('https://foreign.example/preview.png'));
 assert.throws(()=>safePngPreview('data:image/svg+xml;base64,'+Buffer.from('<svg><script>alert(1)</script></svg>').toString('base64')));
 assert.throws(()=>safePngPreview(Buffer.from('<script>alert(1)</script>').toString('base64')));
 assert.throws(()=>safePngPreview(png([chunk('acTL',Buffer.alloc(8))]).toString('base64')));
 assert.throws(()=>safePngPreview(png([chunk('tEXt',Buffer.from('private name'))]).toString('base64')));
 assert.throws(()=>safePngPreview(Buffer.concat([b,Buffer.from('unexpected-tail')]).toString('base64')));
});

import {canAccessRoute} from '../src/permissions.js';
import {publicShareAccess,normalizePublicShare,publicShareListPath,publicSharePath,buildApproval,buildRejection,buildRevocation,publicShareStatus,safePngResponse} from '../src/pages/public-share-review.js';
import {createHash} from 'node:crypto';
const platform={id:1,role:'platform_admin',status:'active',org_id:null,capabilities:['public_share.supervise']};
const manager={id:2,role:'org_admin',status:'active',org_id:7,org:{id:7,status:'active'},capabilities:['public_share.review']};
const share={id:8,org_id:7,owner_id:22,owner_role:'student',work_id:11,revision_id:16,revision_number:2,snapshot_hash:'a'.repeat(64),title:'匿名创作',description:'<script>safe text</script>',has_image:false,image_hash:null,status:'pending',revision:1,requested_at:'2026-12-29T12:00:00Z',link_state:'not_issued',can_review:true,can_revoke:false,confirmations:{public_content:true,authorized_content:true,image_rights:true,copyright:true,image_from_work:false},token:'NEVER_SHOW',raw_public_path:'NEVER_SHOW',content:'NEVER_SHOW'};
test('review and supervise have distinct capability roles; manager scoped to own institution, no self-approval or public token/raw source field',()=>{
 assert.equal(canAccessRoute(manager,'/org/public-shares'),true);assert.equal(canAccessRoute(platform,'/admin/public-shares'),true);
 assert.equal(canAccessRoute(platform,'/org/public-shares'),false);
 assert.equal(canAccessRoute({...manager,capabilities:['work.review']},'/org/public-shares'),false);
 assert.equal(publicShareAccess({...manager,role:'teacher'},'org'),false);
 assert.equal(normalizePublicShare(manager,'org',{...share,org_id:9}),null);
 const row=normalizePublicShare(manager,'org',share);
 assert.equal(row.canReview,true);assert.equal(row.revisionId,16);assert.doesNotMatch(JSON.stringify(row),/NEVER_SHOW/);
 assert.equal(normalizePublicShare(manager,'org',{...share,owner_id:manager.id}).canReview,false);
 assert.equal(normalizePublicShare(platform,'admin',share).canReview,false);
 assert.match(publicShareListPath('org',{status:'pending',page:2}),/scope=review/);assert.match(publicShareListPath('admin',{orgId:7}),/org_id=7/);
 assert.equal(publicSharePath('org',8),'/org/public-shares/8');
});
test('approval requires own pending share, exact reviewed metadata, all independent human declarations, and safe rendered preview',()=>{
 const row=normalizePublicShare(manager,'org',share),checks={reviewed:true,authorization:true,rights:true,privacy:true,previewReady:true};
 assert.deepEqual(buildApproval(manager,row,checks),{revision:1,status:'approved',confirm_public_safe:true});
 for(const field of Object.keys(checks))assert.throws(()=>buildApproval(manager,row,{...checks,[field]:false}),/确认|预览/);
 assert.throws(()=>buildApproval(platform,normalizePublicShare(platform,'admin',share),checks),/审核|权限/);
 assert.throws(()=>buildApproval(manager,{...row,authorConfirmations:{...row.authorConfirmations,authorized_content:false}},checks),/声明|确认/);
 assert.deepEqual(buildRejection(manager,row,'补充授权凭据'),{revision:1,status:'rejected',reason:'补充授权凭据'});
 assert.throws(()=>buildRejection(manager,row,''));
 const approved=normalizePublicShare(platform,'admin',{...share,status:'approved',link_state:'active',can_revoke:true,expires_at:'2027-01-01T00:00:00Z'});
 assert.equal(publicShareStatus(approved).label,'已批准');
 assert.deepEqual(buildRevocation(platform,approved,'撤回公开权限'),{reason:'撤回公开权限'});
 assert.throws(()=>buildRevocation(platform,approved,' '));
});
test('authenticated image/png response matches safe static bytes and, with WebCrypto, validates the declared SHA256',async()=>{
 const bytes=png(),imageHash=createHash('sha256').update(bytes).digest('hex');
 const response=new Response(bytes,{headers:{'Content-Type':'image/png','Content-Length':String(bytes.length)}});
 const r=await safePngResponse(response,imageHash);assert.equal(r.width,1);assert.equal(r.hashVerified,true);
 await assert.rejects(safePngResponse(new Response(bytes,{headers:{'Content-Type':'text/html'}}),imageHash));
 await assert.rejects(safePngResponse(new Response(bytes,{headers:{'Content-Type':'image/png'}}),'0'.repeat(64)));
});
