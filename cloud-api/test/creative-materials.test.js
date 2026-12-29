import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';
import {openDb,insertRow,row,run,CURRENT_SCHEMA_VERSION} from '../src/db.js';import {signToken} from '../src/auth.js';import {buildApp} from '../src/app.js';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGNUcGhgYGBgYgADAApKAOTVKb5wAAAAAElFTkSuQmCC','base64');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const wav=()=>{const b=Buffer.alloc(44+32000);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(b.length-44,40);return b;};
const data=(r,status=200)=>{assert.equal(r.statusCode,status,r.body.slice(0,400));return r.json().data;};
async function fixture(t){
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-creative-fixture-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));const cloudDir=path.join(d,'cloud');fs.mkdirSync(cloudDir);
 const db=openDb(':memory:');const a=insertRow(db,'orgs',{name:'Synthetic A',code:'creative-a'}),b=insertRow(db,'orgs',{name:'Synthetic B',code:'creative-b'});let n=0,i=0;
 const user=(role,org_id)=>insertRow(db,'users',{role,org_id,status:'active',phone:'1399050'+String(++i).padStart(4,'0'),name:'Synthetic '+role,password_hash:'fixture'});
 const platform=user('platform_admin',null),owner=user('org_admin',a),teacher=user('teacher',a),student=user('student',a),foreign=user('org_admin',b),other=user('student',b);
 const category=insertRow(db,'material_categories',{name:'Synthetic Category',sort:1});const legacy=insertRow(db,'creative_materials',{org_id:a,title:'Synthetic legacy',url:'https://outside.invalid/secret.png',cover:'https://outside.invalid/cover',status:'published',downloads:123,type:'image'});
 const app=await buildApp({db,cloudDir});t.after(async()=>{await app.close();db.close();});
 const actor=id=>row(db,'SELECT * FROM users WHERE id=?',[id]);
 const req=(id,method,url,payload,headers={})=>app.inject({method,url,...(payload===undefined?{}:{payload}),headers:{...(id?{authorization:'Bearer '+signToken(actor(id))}:{}),...headers}});
 const base=id=>id===platform?'/api/admin/creative-materials':'/api/org/creative-materials';
 const intent=(bytes=png,extra={})=>({filename:'synthetic.png',title:'Synthetic Star',category_id:category,tags:['Synthetic','star'],format:'png',size_bytes:bytes.length,sha256:sha(bytes),request_id:'synthetic-material-'+String(++n).padStart(8,'0'),confirm_distribution_rights:true,allow_project_use:true,license_note:'Synthetic educational redistribution and project use authorized',...extra});
 const init=(id,p)=>req(id,'POST',base(id)+'/uploads',p);
 const put=(id,u,bytes)=>req(id,'PUT',base(id)+'/uploads/'+u+'/content',bytes,{'content-type':'application/octet-stream','content-length':String(bytes.length)});
 const upload=async(id,bytes=png,extra={})=>{const u=data(await init(id,intent(bytes,extra)),201);const result=data(await put(id,u.upload_id,bytes));assert.equal(result.status,'completed');return result.material;};
 return {d,cloudDir,db,a,b,platform,owner,teacher,student,foreign,other,category,legacy,req,base,intent,init,put,upload};
}
test('managed creative file scope, draft/publish CAS, exact bytes, explicit rights, no course asset alias or old URLs',async t=>{
 const f=await fixture(t);assert.equal(CURRENT_SCHEMA_VERSION,25);
 const old=data(await f.req(f.owner,'GET',f.base(f.owner)+'?scope=managed'));assert.equal(old[0].legacy_unmanaged,true);assert.equal(old[0].url,undefined);assert.equal(old[0].cover,undefined);assert.equal(old[0].delivery_requests,0);assert.equal(data(await f.req(f.student,'GET',f.base(f.student))).length,0);
 assert.equal((await f.init(f.teacher,f.intent())).statusCode,403);assert.equal((await f.init(f.student,f.intent())).statusCode,403);assert.equal((await f.init(f.owner,f.intent(png,{org_id:f.b}))).statusCode,400);assert.equal((await f.req(f.platform,'POST',f.base(f.platform),{url:'https://outside.invalid/'})).statusCode,404);
 const a=await f.upload(f.owner);assert.equal(a.status,'draft');assert.equal(a.org_id,f.a);assert.equal(a.attachment.sha256,sha(png));assert.equal(a.attachment.allow_project_use,true);assert.equal(a.attachment.import_available,false);assert.equal(a.url,undefined);assert.equal(a.blob_id,undefined);
 assert.equal((await f.req(f.student,'GET',f.base(f.student)+'/'+a.id+'/download')).statusCode,404);assert.equal((await f.req(f.foreign,'GET',f.base(f.foreign)+'/'+a.id)).statusCode,404);
 const pub=data(await f.req(f.owner,'PUT',f.base(f.owner)+'/'+a.id,{revision:a.revision,status:'published'}));assert.equal(pub.status,'published');assert.equal(pub.attachment.import_available,true);assert.equal((await f.req(f.platform,'DELETE','/api/admin/material-categories/'+f.category)).statusCode,409);assert.equal(pub.revision,a.revision+1);
 assert.equal((await f.req(f.owner,'PUT',f.base(f.owner)+'/'+a.id,{revision:a.revision,title:'stale'})).statusCode,409);
 for(const actor of [f.teacher,f.student]){const list=data(await f.req(actor,'GET',f.base(actor)+'?q=Star&type=image&category_id='+f.category));assert.deepEqual(list.map(x=>x.id),[a.id]);const dl=await f.req(actor,'GET',f.base(actor)+'/'+a.id+'/import');assert.equal(dl.statusCode,200);assert.deepEqual(dl.rawPayload,png);assert.equal(dl.headers['x-content-sha256'],sha(png));assert.equal(dl.headers['content-type'],'image/png');assert.match(dl.headers['cache-control'],/no-store/);}
 assert.equal((await f.req(f.other,'GET',f.base(f.other)+'/'+a.id+'/download')).statusCode,404);assert.equal(data(await f.req(f.other,'GET',f.base(f.other))).length,0);assert.equal((await f.req(f.student,'GET','/api/org/assets/'+a.id+'/download')).statusCode,404);
 assert.equal((await f.req(f.owner,'PUT',f.base(f.owner)+'/'+a.id,{revision:pub.revision,org_id:f.b})).statusCode,400);
 const notAllowed=await f.upload(f.platform,png,{allow_project_use:false});data(await f.req(f.platform,'PUT',f.base(f.platform)+'/'+notAllowed.id,{revision:notAllowed.revision,status:'published'}));assert.equal((await f.req(f.other,'GET',f.base(f.other)+'/'+notAllowed.id+'/download')).statusCode,200);assert.equal((await f.req(f.other,'GET',f.base(f.other)+'/'+notAllowed.id+'/import')).statusCode,403);
 const archived=data(await f.req(f.owner,'DELETE',f.base(f.owner)+'/'+a.id,{revision:pub.revision}));assert.equal(archived.status,'archived');assert.equal((await f.req(f.student,'GET',f.base(f.student)+'/'+a.id+'/download')).statusCode,404);assert.equal((await f.req(f.owner,'GET',f.base(f.owner)+'/'+a.id+'/download')).statusCode,404);
});
test('strict raw upload reservation, replay and WAV parsing, tamper denies; no real network or file-path input',async t=>{
 const f=await fixture(t),v=wav(),p=f.intent(v,{filename:'fixture.wav',format:'wav'});const first=data(await f.init(f.owner,p),201);
 assert.equal(data(await f.init(f.owner,p)).upload_id,first.upload_id);assert.equal((await f.init(f.owner,{...p,title:'different'})).statusCode,409);
 assert.equal((await f.put(f.foreign,first.upload_id,v)).statusCode,404);const done=data(await f.put(f.owner,first.upload_id,v));assert.equal(done.material.attachment.format,'wav');assert.equal(done.material.attachment.mime,'audio/wav');
 assert.equal(data(await f.req(f.owner,'GET',f.base(f.owner)+'/uploads/'+first.upload_id)).material.id,done.material.id);
 for(const bad of [{url:'https://outside.invalid/'},{filename:'../x.png'},{format:'svg'},{confirm_distribution_rights:false},{allow_project_use:'true'},{sha256:'x'},{size_bytes:999999999}])assert.ok([400,413].includes((await f.init(f.owner,f.intent(png,bad))).statusCode));
 const malformed=Buffer.from(v);malformed.writeUInt16LE(3,22);const bad=data(await f.init(f.owner,f.intent(malformed,{filename:'bad.wav',format:'wav'})),201);assert.equal((await f.put(f.owner,bad.upload_id,malformed)).statusCode,400);
 const fake=Buffer.from('<script>not a png</script>');const not=data(await f.init(f.owner,f.intent(fake)),201);assert.equal((await f.put(f.owner,not.upload_id,fake)).statusCode,400);
 const tamper=Buffer.from(png);tamper[0]^=1;const q=data(await f.init(f.owner,f.intent(png)),201);assert.equal((await f.put(f.owner,q.upload_id,tamper)).statusCode,409);
 const blob=row(f.db,'SELECT * FROM creative_material_blobs WHERE id=?',[row(f.db,'SELECT blob_id FROM creative_materials WHERE id=?',[done.material.id]).blob_id]);const file=path.join(f.cloudDir,'creative-materials',blob.storage_key,'original');fs.writeFileSync(file,Buffer.alloc(v.length,1));assert.equal((await f.req(f.owner,'GET',f.base(f.owner)+'/'+done.material.id+'/download')).statusCode,409);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM creative_material_blobs').n,1);
});

test('v23 legacy migration and verified classroom handoff remain independent of creative materials',async t=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-creative-migrate-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));const file=path.join(d,'fixture.sqlite');const {DatabaseSync}=await import('node:sqlite');let db=new DatabaseSync(file);
 db.exec("CREATE TABLE creative_materials(id INTEGER PRIMARY KEY AUTOINCREMENT,org_id INTEGER,category_id INTEGER,title TEXT,type TEXT,url TEXT,cover TEXT,tags TEXT DEFAULT '[]',status TEXT DEFAULT 'published',downloads INTEGER DEFAULT 0,created_at TEXT DEFAULT (datetime('now'))); INSERT INTO creative_materials(title,type,url,downloads) VALUES ('Historical fixture','image','https://outside.invalid/legacy',123); PRAGMA user_version=23;");
 db.close();db=openDb(file);assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);const legacy=row(db,'SELECT * FROM creative_materials');assert.equal(legacy.blob_id,null);assert.equal(legacy.downloads,123);assert.equal(legacy.delivery_requests,0);assert.equal(legacy.url,'https://outside.invalid/legacy');db.close();
 const f=await fixture(t),item=await f.upload(f.owner);data(await f.req(f.owner,'PUT',f.base(f.owner)+'/'+item.id,{revision:item.revision,status:'published'}));
 const cls=insertRow(f.db,'classes',{org_id:f.a,name:'Synthetic class',teacher_id:f.teacher,status:'active'}),course=insertRow(f.db,'course_series',{source:'school',org_id:f.a,title:'Synthetic lesson',status:'published'}),lesson=insertRow(f.db,'lessons',{series_id:course,title:'Synthetic lesson',status:'published'}),meeting=insertRow(f.db,'meetings',{org_id:f.a,class_id:cls,lesson_id:lesson,opened_by:f.teacher,state:'live',title:'Synthetic live',join_code:'654321',cap_per_student:3});
 run(f.db,'INSERT INTO class_members(class_id,user_id) VALUES (?,?)',[cls,f.student]);run(f.db,'INSERT INTO meeting_members(meeting_id,user_id) VALUES (?,?)',[meeting,f.student]);
 const auth='Bearer '+signToken(row(f.db,'SELECT * FROM users WHERE id=?',[f.student]),{meeting_id:meeting,class_id:cls});const headers={authorization:auth};
 assert.equal((await f.req(null,'GET','/api/org/meetings/current',undefined,headers)).statusCode,200);
 for(const url of ['/api/org/creative-materials','/api/org/creative-materials/categories','/api/org/creative-materials/'+item.id+'/download','/api/org/creative-materials/'+item.id+'/import'])assert.equal((await f.req(null,'GET',url,undefined,headers)).statusCode,403);
 const bid=row(f.db,'SELECT blob_id FROM creative_materials WHERE id=?',[item.id]).blob_id;assert.throws(()=>run(f.db,'UPDATE creative_material_blobs SET allow_project_use=0 WHERE id=?',[bid]),/immutable/);
});
