import {grantSyntheticStudentConsents} from './support/student-consent-fixtures.js';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import zlib from 'node:zlib';
import {openDb,insertRow,row,run,CURRENT_SCHEMA_VERSION} from '../src/db.js';import {buildApp} from '../src/app.js';import {signToken} from '../src/auth.js';
const S='/api/org/public-shares',A='/api/admin/public-shares',W='/api/org/cloud/works';
function crc(buf){let c=0xffffffff;for(const b of buf){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;}
function chunk(type,data){const t=Buffer.from(type),n=Buffer.alloc(4),sum=Buffer.alloc(4);n.writeUInt32BE(data.length);sum.writeUInt32BE(crc(Buffer.concat([t,data])));return Buffer.concat([n,t,data,sum]);}
const head=Buffer.alloc(13);head.writeUInt32BE(1);head.writeUInt32BE(1,4);head[8]=8;head[9]=6;
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',head),chunk('IDAT',zlib.deflateSync(Buffer.alloc(5))),chunk('IEND',Buffer.alloc(0))]);
const uri='data:image/png;base64,'+png.toString('base64');
const declarations={confirm_public_content:true,confirm_authorized_content:true,confirm_image_rights:true,confirm_copyright:true};
async function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'academy-share-')),db=openDb(':memory:');
 const a=insertRow(db,'orgs',{name:'独立教学机构A',code:'SA'}),b=insertRow(db,'orgs',{name:'独立教学机构B',code:'SB'});
 let n=0;const u=(role,org_id,name)=>insertRow(db,'users',{org_id,role,status:'active',name,phone:'1398765'+String(++n).padStart(4,'0'),password_hash:'fixture'});
 const platform=u('platform_admin',null,'Synthetic supervisor'),admin=u('org_admin',a,'Synthetic reviewer'),student=u('student',a,'学生张明'),otherStudent=u('student',a,'学生李明'),foreignAdmin=u('org_admin',b,'Foreign reviewer');
 const teacher=u('teacher',a,'Teacher tester'),cls=insertRow(db,'classes',{org_id:a,teacher_id:teacher,name:'星辰实验班'});
 insertRow(db,'class_members',{class_id:cls,user_id:student});
 grantSyntheticStudentConsents(db,null,['public_share']);
 const app=await buildApp({db,cloudDir:dir});t.after(async()=>{await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true});});
 const raw=(user,method,url,body,scope)=>app.inject({method,url,payload:body,headers:user?{authorization:'Bearer '+signToken(row(db,'SELECT * FROM users WHERE id=?',[user]),scope)}:{}});
 const call=async(user,method,url,body,status=200,scope)=>{const r=await raw(user,method,url,body,scope);assert.equal(r.statusCode,status,r.body);return r.body?r.json():null;};
 const create=async(owner=student,project='private-project')=>{
  const w=(await call(owner,'POST',W,{project_id:project,title:'Original private work title',description:'Private source description'},201)).data;
  const rev=(await call(owner,'POST',W+'/'+w.id+'/revisions',{files:[{path:'index.html',content:'<script>SECRET_SOURCE_SCRIPT</script>'}]},201)).revision;
  return {w,rev};
 };
 const publish=async(owner,w,rev)=>call(owner,'POST',W+'/'+w.id+'/publish',{revision_id:rev.id});
 const request=(owner,w,rev,extra={},status=201)=>call(owner,'POST',S,{work_id:w.id,revision_id:rev.id,title:'Public <b> story & learning',description:'Independent static description',...declarations,...extra},status).then(x=>x.data||x.error);
 const approve=(id,revision,actor=admin)=>call(actor,'PUT',S+'/'+id+'/review',{revision,status:'approved',confirm_public_safe:true}).then(x=>x.data);
 const issue=(id,revision,extra={},status=200)=>call(student,'POST',S+'/'+id+'/issue',{revision,days:3,confirm_public_share:true,...extra},status).then(x=>x.data||x.error);
 return {db,dir,a,b,platform,admin,student,otherStudent,foreignAdmin,teacher,cls,raw,call,create,publish,request,approve,issue};
}
test('application requires explicit exact published snapshot, declarations and clean manually supplied public fields',async t=>{
 const f=await fixture(t),{w,rev}=await f.create();
 await f.request(f.student,w,rev,{},409);
 await f.publish(f.student,w,rev);
 await f.request(f.otherStudent,w,rev,{},403);
 await f.request(f.student,w,rev,{confirm_authorized_content:false},400);
 await f.request(f.student,w,rev,{confirm_authorized_content:undefined,confirm_guardian_permission:true},400);
 await f.request(f.student,w,rev,{confirm_guardian_permission:true},400);
 await f.request(f.student,w,rev,{title:'学生张明的作品'},400);
 await f.request(f.student,w,rev,{description:'visit https://outside.invalid/path'},400);
 await f.request(f.student,w,rev,{image_data_uri:uri},400);
 await f.request(f.student,w,rev,{image_data_uri:'https://outside.invalid/image.png',confirm_image_from_work:true},400);
 const later=(await f.call(f.student,'POST',W+'/'+w.id+'/revisions',{files:[{path:'index.html',content:'Latest private draft'}]},201)).revision;
 await f.request(f.student,w,later,{},409);
 const s=await f.request(f.student,w,rev,{image_data_uri:uri,confirm_image_from_work:true});
 assert.equal(s.confirmations.authorized_content,true);assert.ok(!Object.hasOwn(s.confirmations,'guardian_permission'));
 assert.equal(s.status,'pending');assert.equal(s.revision_id,rev.id);assert.equal(s.revision_number,rev.number);assert.equal(s.has_image,true);assert.ok(/^[a-f0-9]{64}$/.test(s.snapshot_hash));
 assert.ok(!JSON.stringify(s).includes('SECRET_SOURCE_SCRIPT')&&!('token_digest' in s)&&!('public_path' in s));
 await f.issue(s.id,s.revision,{},409);
 await f.request(f.student,w,rev,{},409);
});
test('review restricted to separate same-tenant institution administrator and static proposed image; approval not a public link',async t=>{
 const f=await fixture(t),{w,rev}=await f.create();await f.publish(f.student,w,rev);const s=await f.request(f.student,w,rev,{image_data_uri:uri,confirm_image_from_work:true});
 const list=await f.call(f.admin,'GET',S+'?scope=review');assert.equal(list.data[0].id,s.id);
 assert.equal(list.data[0].can_review,true);
 await f.call(f.otherStudent,'GET',S+'/'+s.id,undefined,403);
 await f.call(f.foreignAdmin,'GET',S+'/'+s.id,undefined,404);
 await f.call(f.platform,'PUT',A+'/'+s.id+'/review',{revision:s.revision,status:'approved',confirm_public_safe:true},404);
 await f.call(f.student,'PUT',S+'/'+s.id+'/review',{revision:s.revision,status:'approved',confirm_public_safe:true},403);
 await f.call(f.admin,'PUT',S+'/'+s.id+'/review',{revision:s.revision,status:'approved'},400);
 const preview=await f.raw(f.admin,'GET',S+'/'+s.id+'/preview.png');assert.equal(preview.statusCode,200);assert.ok(preview.rawPayload.equals(png));assert.match(preview.headers['content-type'],/^image\/png/);assert.match(preview.headers['cache-control'],/no-store/);
 const review=await f.approve(s.id,s.revision);assert.equal(review.status,'approved');assert.equal(review.link_state,'not_issued');assert.equal(review.can_issue,false);assert.ok(!('public_path' in review));
 assert.equal((await f.call(f.student,'GET',S+'/'+s.id)).data.can_issue,true);
});
test('owner issue returns once-only bearer URL; anonymous page escaped and image only, digest stored without token or source',async t=>{
 const f=await fixture(t),{w,rev}=await f.create();await f.publish(f.student,w,rev);const s=await f.request(f.student,w,rev,{image_data_uri:uri,confirm_image_from_work:true});const a=await f.approve(s.id,s.revision);
 await f.issue(s.id,a.revision,{confirm_public_share:false},400);
 const link=await f.issue(s.id,a.revision);assert.match(link.public_path,/^\/share\/[A-Za-z0-9_-]{43}$/);assert.equal(link.link_state,'active');
 const token=link.public_path.split('/').at(-1),digest=crypto.createHash('sha256').update(token).digest('hex');
 assert.equal(row(f.db,'SELECT token_digest FROM public_work_shares WHERE id=?',[s.id]).token_digest,digest);
 const owner=(await f.call(f.student,'GET',S+'/'+s.id)).data;assert.ok(!('public_path' in owner)&&!('token_digest' in owner)&&!JSON.stringify(owner).includes(token));
 const publicPage=await f.raw(null,'GET',link.public_path);assert.equal(publicPage.statusCode,200,publicPage.body);
 assert.match(publicPage.body,/Public &lt;b&gt; story &amp; learning/);assert.ok(!publicPage.body.includes('<script')&&!publicPage.body.includes('SECRET_SOURCE_SCRIPT')&&!publicPage.body.includes('Original private work title')&&!publicPage.body.includes('学生张明')&&!publicPage.body.includes('独立教学机构A'));
 assert.match(publicPage.headers['content-security-policy'],/script-src 'none'/);assert.match(publicPage.headers['x-robots-tag'],/noindex/);assert.equal(publicPage.headers['referrer-policy'],'no-referrer');assert.match(publicPage.headers['cache-control'],/no-store/);
 const im=await f.raw(null,'GET',link.public_path+'/preview.png');assert.equal(im.statusCode,200);assert.ok(im.rawPayload.equals(png));
 assert.equal((await f.raw(null,'GET',link.public_path+'/index.html')).statusCode,404);
 assert.equal((await f.raw(null,'GET',link.public_path+'?next=https://outside.invalid')).statusCode,404);
 await f.issue(s.id,link.revision,{},409);
 const newLink=await f.issue(s.id,link.revision,{rotate_existing:true});assert.notEqual(newLink.public_path,link.public_path);
 assert.equal((await f.raw(null,'GET',link.public_path)).statusCode,404);
 await f.call(f.admin,'POST',S+'/'+s.id+'/revoke',{reason:'Audit revoked'});
 assert.equal((await f.raw(null,'GET',newLink.public_path)).statusCode,410);
});
test('share old link cannot resurrect after community unpublish and republish, account/tenant reinstatement or version change',async t=>{
 const f=await fixture(t);const {w,rev}=await f.create();await f.publish(f.student,w,rev);
 const make=async()=>{const s=await f.request(f.student,w,rev);const a=await f.approve(s.id,s.revision);return f.issue(s.id,a.revision);};
 const one=await make();await f.call(f.student,'POST',W+'/'+w.id+'/unpublish',{});assert.equal((await f.raw(null,'GET',one.public_path)).statusCode,410);
 await f.publish(f.student,w,rev);assert.equal((await f.raw(null,'GET',one.public_path)).statusCode,410);
 const two=await make();run(f.db,"UPDATE users SET status='disabled' WHERE id=?",[f.student]);run(f.db,"UPDATE users SET status='active' WHERE id=?",[f.student]);
 assert.equal((await f.raw(null,'GET',two.public_path)).statusCode,404);
 grantSyntheticStudentConsents(f.db,[f.student],['public_share']);
 const three=await make();run(f.db,"UPDATE orgs SET status='suspended' WHERE id=?",[f.a]);run(f.db,"UPDATE orgs SET status='active' WHERE id=?",[f.a]);assert.equal((await f.raw(null,'GET',three.public_path)).statusCode,404);
 grantSyntheticStudentConsents(f.db,[f.student],['public_share']);
 const four=await make();await f.call(f.platform,'POST','/api/admin/works/'+w.id+'/takedown',{reason:'moderation'});await f.call(f.platform,'POST','/api/admin/works/'+w.id+'/restore',{});assert.equal((await f.raw(null,'GET',four.public_path)).statusCode,410);
 const five=await make();run(f.db,"UPDATE public_work_shares SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?",[five.id]);assert.equal((await f.raw(null,'GET',five.public_path)).statusCode,410);
 const newer=(await f.call(f.student,'POST',W+'/'+w.id+'/revisions',{files:[{path:'index.html',content:'New version'}]},201)).revision;await f.publish(f.student,w,newer);
 await f.issue(five.id,five.revision,{},409);
});
test('tampering with a reviewed static card retires the link permanently even if original text or image is restored',async t=>{
 const f=await fixture(t),{w,rev}=await f.create();await f.publish(f.student,w,rev);
 const s=await f.request(f.student,w,rev,{image_data_uri:uri,confirm_image_from_work:true});const link=await f.issue(s.id,(await f.approve(s.id,s.revision)).revision);
 const title=s.title;
 run(f.db,'UPDATE public_work_shares SET title=? WHERE id=?',['tampered',s.id]);
 assert.equal((await f.raw(null,'GET',link.public_path)).statusCode,410);
 run(f.db,'UPDATE public_work_shares SET title=? WHERE id=?',[title,s.id]);
 assert.equal((await f.raw(null,'GET',link.public_path)).statusCode,410);
 const second=await f.request(f.student,w,rev,{image_data_uri:uri,confirm_image_from_work:true}),path2=(await f.issue(second.id,(await f.approve(second.id,second.revision)).revision)).public_path;
 const damaged=Buffer.from(png);damaged[damaged.length-1]^=1;
 run(f.db,'UPDATE public_work_shares SET image_png=? WHERE id=?',[damaged,second.id]);
 assert.equal((await f.raw(null,'GET',path2)).statusCode,410);
 assert.equal((await f.raw(null,'GET',path2+'/preview.png')).statusCode,410);
});
test('v5 upgrade adds closed-default public-share storage without changing an existing work',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'academy-share-migrate-')),file=path.join(dir,'old.sqlite');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let db=openDb(file),org=insertRow(db,'orgs',{name:'Legacy organization'}),uid=insertRow(db,'users',{org_id:org,role:'student',name:'Legacy owner',phone:'13912345678',password_hash:'fixture',status:'active'}),work=insertRow(db,'works',{org_id:org,user_id:uid,title:'Existing private work'});
 db.exec('DROP TABLE public_work_shares; PRAGMA user_version=5');db.close();
 db=openDb(file);assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);assert.equal(row(db,'SELECT title FROM works WHERE id=?',[work]).title,'Existing private work');assert.equal(row(db,'SELECT COUNT(*) n FROM public_work_shares').n,0);db.close();
});
test('public share path does not enter application request logs even with logger enabled',async t=>{
 const {Writable}=await import('node:stream');let output='';
 const stream=new Writable({write(c,enc,cb){output+=c.toString();cb();}});
 const db=openDb(':memory:'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'academy-share-log-'));
 const app=await buildApp({db,cloudDir:dir,logger:{level:'info',stream}});t.after(async()=>{await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true});});
 const token=crypto.randomBytes(32).toString('base64url');
 const r=await app.inject({method:'GET',url:'/share/'+token});assert.equal(r.statusCode,404);
 assert.ok(!output.includes(token),'raw bearer URL must not be written to request logs');
});
