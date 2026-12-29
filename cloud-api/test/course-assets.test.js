import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openDb,insertRow,row,run,CURRENT_SCHEMA_VERSION } from '../src/db.js';
import { signToken } from '../src/auth.js';
import { buildApp } from '../src/app.js';
import { createBackup,verifyBackup,restoreBackup } from '../src/backup.js';
const sha=b=>createHash('sha256').update(b).digest('hex');
const pdf=()=>{
 const parts=['%PDF-1.4\n'],offsets=[0],objs=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>','<< /Length 0 >>\nstream\n\nendstream'];
 for(const [i,obj] of objs.entries()){offsets.push(Buffer.byteLength(parts.join('')));parts.push(`${i+1} 0 obj\n${obj}\nendobj\n`);}
 const xref=Buffer.byteLength(parts.join(''));parts.push('xref\n0 5\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n');return Buffer.from(parts.join(''));
};
function crc32(b){let n=0xffffffff;for(const x of b){n^=x;for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0);}return (n^0xffffffff)>>>0;}
function storedZip(entries) {
 const files=[],central=[];let offset=0;
 for(const [name,text] of Object.entries(entries)){
  const n=Buffer.from(name),b=Buffer.from(text),crc=crc32(b),l=Buffer.alloc(30),c=Buffer.alloc(46);
  l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt32LE(crc,14);l.writeUInt32LE(b.length,18);l.writeUInt32LE(b.length,22);l.writeUInt16LE(n.length,26);
  c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt32LE(crc,16);c.writeUInt32LE(b.length,20);c.writeUInt32LE(b.length,24);c.writeUInt16LE(n.length,28);c.writeUInt32LE(offset,42);
  files.push(l,n,b);central.push(c,n);offset+=l.length+n.length+b.length;
 }
 const end=Buffer.alloc(22),cd=Buffer.concat(central);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(Object.keys(entries).length,8);end.writeUInt16LE(Object.keys(entries).length,10);end.writeUInt32LE(cd.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...files,cd,end]);
}
const PPTX={'[Content_Types].xml':'<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
 '_rels/.rels':'<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>',
 'ppt/presentation.xml':'<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>',
 'ppt/slides/slide1.xml':'<?xml version="1.0"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>'};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGNUcGhgYGBgYgADAApKAOTVKb5wAAAAAElFTkSuQmCC','base64');
const jpeg=Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDz2iiivoTzD//Z','base64');
const mp4=Buffer.from('AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAMVbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAAMgAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAj90cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAAMgAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAADIAAAAAAABAAAAAAG3bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAoAAAACABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABYm1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAASJzdGJsAAAAvnN0c2QAAAAAAAAAAQAAAK5hdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAAAAABFUxhdmM2My4yNC4xMDAgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAANGF2Y0MBZAAK/+EAF2dkAAqs2V7ARAAAAwAEAAADACg8SJZYAQAGaOvjyyLA/fj4AAAAABBwYXNwAAAAAQAAAAEAAAAUYnRydAAAAAAAAG+QAAAAAAAAABhzdHRzAAAAAAAAAAEAAAABAAAIAAAAABxzdHNjAAAAAAAAAAEAAAABAAAAAQAAAAEAAAAUc3RzegAAAAAAAALKAAAAAQAAABRzdGNvAAAAAAAAAAEAAANFAAAAYnVkdGEAAABabWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAtaWxzdAAAACWpdG9vAAAAHWRhdGEAAAABAAAAAExhdmY2My4xNi4xMDAAAAAIZnJlZQAAAtJtZGF0AAACrQYF//+p3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE2NSByMzIyMiBiMzU2MDVhIC0gSC4yNjQvTVBFRy00IEFWQyBjb2RlYyAtIENvcHlsZWZ0IDIwMDMtMjAyNSAtIGh0dHA6Ly93d3cudmlkZW9sYW4ub3JnL3gyNjQuaHRtbCAtIG9wdGlvbnM6IGNhYmFjPTEgcmVmPTMgZGVibG9jaz0xOjA6MCBhbmFseXNlPTB4MzoweDExMyBtZT1oZXggc3VibWU9NyBwc3k9MSBwc3lfcmQ9MS4wMDowLjAwIG1peGVkX3JlZj0xIG1lX3JhbmdlPTE2IGNocm9tYV9tZT0xIHRyZWxsaXM9MSA4eDhkY3Q9MSBjcW09MCBkZWFkem9uZT0yMSwxMSBmYXN0X3Bza2lwPTEgY2hyb21hX3FwX29mZnNldD0tMiB0aHJlYWRzPTEgbG9va2FoZWFkX3RocmVhZHM9MSBzbGljZWRfdGhyZWFkcz0wIG5yPTAgZGVjaW1hdGU9MSBpbnRlcmxhY2VkPTAgYmx1cmF5X2NvbXBhdD0wIGNvbnN0cmFpbmVkX2ludHJhPTAgYmZyYW1lcz0zIGJfcHlyYW1pZD0yIGJfYWRhcHQ9MSBiX2JpYXM9MCBkaXJlY3Q9MSB3ZWlnaHRiPTEgb3Blbl9nb3A9MCB3ZWlnaHRwPTIga2V5aW50PTI1MCBrZXlpbnRfbWluPTUgc2NlbmVjdXQ9NDAgaW50cmFfcmVmcmVzaD0wIHJjX2xvb2thaGVhZD00MCByYz1jcmYgbWJ0cmVlPTEgY3JmPTIzLjAgcWNvbXA9MC42MCBxcG1pbj0wIHFwbWF4PTY5IHFwc3RlcD00IGlwX3JhdGlvPTEuNDAgYXE9MToxLjAwAIAAAAAVZYiEAD///uZ1+BTY8h6SxAYgqcOB','base64');
const code=(r,status,c)=>{assert.equal(r.statusCode,status,r.body);assert.equal(r.json().error.code,c,r.body);};
const data=(r,status=200)=>{assert.equal(r.statusCode,status,r.body);return r.json().data;};
function temp(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-course-resources-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;}
async function fixture(t,{disk=false}={}){
 const d=temp(t),cloudDir=path.join(d,'cloud');fs.mkdirSync(cloudDir);const file=path.join(d,'kaka.sqlite'),db=openDb(disk?file:':memory:');let n=0,seq=0;
 const org=(name)=>insertRow(db,'orgs',{name,code:name}),a=org('Synthetic A'),b=org('Synthetic B');
 const user=(role,org_id)=>insertRow(db,'users',{role,org_id,status:'active',phone:'1399040'+String(++n).padStart(4,'0'),name:'Synthetic '+role,password_hash:'fixture'});
 const admin=user('platform_admin',null),owner=user('org_admin',a),teacher=user('teacher',a),student=user('student',a),foreign=user('org_admin',b),foreignStudent=user('student',b);
 const course=(org_id,source='school',status='draft')=>insertRow(db,'course_series',{source,org_id,status,title:'Synthetic course',created_by:owner});
 const c=course(a),official=course(null,'official','published');
 const lesson=sid=>insertRow(db,'lessons',{series_id:sid,title:'Synthetic lesson',status:'published'});
 const l=lesson(c),otherLesson=lesson(c),officialLesson=lesson(official);
 const app=await buildApp({db,cloudDir});let closed=false;
 const close=async()=>{if(!closed){closed=true;await app.close();db.close();}};t.after(close);
 const token=(id,scope)=>'Bearer '+signToken(row(db,'SELECT * FROM users WHERE id=?',[id]),scope);
 const req=(id,method,url,payload,headers={})=>app.inject({method,url,...(payload===undefined?{}:{payload}),headers:{...(id?{authorization:token(id)}:{}),...headers}});
 const base=id=>id===admin?'/api/admin':'/api/org';
 const init=(id,lid,format,bytes,extra={})=>req(id,'POST',base(id)+'/lessons/'+lid+'/assets/uploads',{filename:'course.'+(format==='jpeg'?'jpg':format),title:'Resource fixture',format,size_bytes:bytes.length,request_id:'upload-fixture-'+String(++seq).padStart(10,'0'),confirm_rights:true,...extra});
 const put=(id,upload,bytes)=>req(id,'PUT',base(id)+'/asset-uploads/'+upload+'/content',bytes,{'content-type':'application/octet-stream','content-length':String(bytes.length)});
 const upload=async(id,lid,format,bytes,extra={})=>{const p=data(await init(id,lid,format,bytes,extra),201);const done=data(await put(id,p.upload_id,bytes));assert.equal(done.status,'completed');return done.asset;};
 return {d,cloudDir,file,db,a,b,admin,owner,teacher,student,foreign,foreignStudent,c,l,otherLesson,official,officialLesson,req,token,init,put,upload,close};
}
test('authenticated raw PDF upload, exact original bytes and protected actual inline preview; no untrusted storage paths in DTO',async t=>{
 const f=await fixture(t),bytes=pdf();
 const a=await f.upload(f.owner,f.l,'pdf',bytes,{filename:'教学资料.pdf'});
 assert.equal(a.attachment.filename,'教学资料.pdf');assert.equal(a.attachment.format,'pdf');assert.equal(a.attachment.size_bytes,bytes.length);assert.equal(a.attachment.sha256,sha(bytes));assert.equal(a.attachment.preview.source,'original');
 assert.equal(a.file_path,null);assert.equal(a.url,null);assert.ok(!JSON.stringify(a).includes(f.cloudDir));assert.equal(a.blob_id,undefined);
 const dl=await f.req(f.owner,'GET','/api/org/assets/'+a.id+'/download');assert.equal(dl.statusCode,200,dl.body);assert.deepEqual(dl.rawPayload,bytes);assert.match(dl.headers['content-disposition'],/^attachment/);assert.equal(dl.headers['x-content-sha256'],sha(bytes));
 const prev=await f.req(f.teacher,'GET','/api/org/assets/'+a.id+'/preview');assert.equal(prev.statusCode,200,prev.body);assert.deepEqual(prev.rawPayload,bytes);assert.equal(prev.headers['content-type'],'application/pdf');assert.match(prev.headers['content-disposition'],/^inline/);assert.match(prev.headers['cache-control'],/no-store/);assert.equal(prev.headers['x-content-type-options'],'nosniff');
 assert.equal((await f.req(null,'GET','/api/org/assets/'+a.id+'/download')).statusCode,401);
 assert.equal((await f.req(f.student,'GET','/api/org/assets/'+a.id+'/preview')).statusCode,404);
 assert.equal((await f.req(f.foreign,'GET','/api/org/assets/'+a.id+'/download')).statusCode,404);
 run(f.db,"UPDATE course_series SET status='published' WHERE id=?",[f.c]);
 assert.equal((await f.req(f.student,'GET','/api/org/assets/'+a.id+'/download')).statusCode,200);
 const course=data(await f.req(f.student,'GET','/api/org/courses/'+f.c));assert.equal(course.lessons[0].assets[0].attachment.sha256,sha(bytes));assert.equal(course.lessons[0].assets[0].blob_id,undefined);
});
test('PPTX exact download; author explicitly associates same-lesson PDF preview; deleting source asset preserves referenced bytes until last release',async t=>{
 const f=await fixture(t),ppt=storedZip(PPTX),p=await f.upload(f.owner,f.l,'pptx',ppt),r=await f.upload(f.owner,f.l,'pdf',pdf()),wrong=await f.upload(f.owner,f.otherLesson,'pdf',pdf());
 const download=await f.req(f.owner,'GET','/api/org/assets/'+p.id+'/download');assert.equal(download.statusCode,200);assert.deepEqual(download.rawPayload,ppt);
 code(await f.req(f.owner,'GET','/api/org/assets/'+p.id+'/preview'),409,'asset_preview_unavailable');
 code(await f.req(f.owner,'PUT','/api/org/assets/'+p.id+'/preview',{preview_asset_id:wrong.id,confirmed_corresponding:true}),400,'asset_preview_invalid');
 code(await f.req(f.owner,'PUT','/api/org/assets/'+p.id+'/preview',{preview_asset_id:r.id,confirmed_corresponding:false}),400,'asset_preview_invalid');
 const linked=data(await f.req(f.owner,'PUT','/api/org/assets/'+p.id+'/preview',{preview_asset_id:r.id,confirmed_corresponding:true}));
 assert.equal(linked.attachment.preview.source,'author_provided');assert.equal(linked.attachment.preview.sha256,r.attachment.sha256);
 const blob=row(f.db,'SELECT blob_id FROM lesson_assets WHERE id=?',[r.id]).blob_id;
 assert.equal((await f.req(f.owner,'DELETE','/api/org/assets/'+r.id)).statusCode,200);
 assert.equal(row(f.db,'SELECT state FROM course_asset_blobs WHERE id=?',[blob]).state,'ready');
 const prev=await f.req(f.owner,'GET','/api/org/assets/'+p.id+'/preview');assert.equal(prev.statusCode,200);assert.deepEqual(prev.rawPayload,pdf());
 assert.equal((await f.req(f.owner,'DELETE','/api/org/assets/'+p.id)).statusCode,200);
 const retired=row(f.db,'SELECT state FROM course_asset_blobs WHERE id=?',[blob]);assert.equal(retired.state,'retired');
 assert.equal((await f.req(f.owner,'GET','/api/org/assets/'+p.id+'/preview')).statusCode,404);
});
test('upload authorization, stable request and exact length/type validation; forged metadata and arbitrary source URLs cannot create managed assets',async t=>{
 const f=await fixture(t),bytes=pdf();
 assert.equal((await f.init(f.student,f.l,'pdf',bytes)).statusCode,403);
 assert.equal((await f.init(f.teacher,f.l,'pdf',bytes)).statusCode,403);
 assert.equal((await f.init(f.foreign,f.l,'pdf',bytes)).statusCode,404);
 for(const patch of [{filename:'../unsafe.pdf'},{filename:'document.html'},{format:'svg'},{confirm_rights:false},{size_bytes:33554433},{url:'https://example.invalid/file.pdf'}]){
   const r=await f.init(f.owner,f.l,'pdf',bytes,patch);assert.ok([400,413].includes(r.statusCode),r.body);
 }
 const key='stable-upload-fixture-00001',first=data(await f.init(f.owner,f.l,'pdf',bytes,{request_id:key}),201);
 assert.equal(data(await f.init(f.owner,f.l,'pdf',bytes,{request_id:key})).upload_id,first.upload_id);
 code(await f.init(f.owner,f.l,'pdf',bytes,{request_id:key,title:'different'}),409,'asset_upload_conflict');
 assert.equal((await f.put(f.foreign,first.upload_id,bytes)).statusCode,404);
 const done=data(await f.put(f.owner,first.upload_id,bytes));assert.equal(done.status,'completed');
 assert.equal(data(await f.req(f.owner,'GET','/api/org/asset-uploads/'+first.upload_id)).asset.id,done.asset.id);
 assert.equal(data(await f.put(f.owner,first.upload_id,bytes)).asset.id,done.asset.id);
 const bad=Buffer.from('<html>synthetic wrong format</html>'),p=data(await f.init(f.owner,f.l,'pdf',bad),201);
 code(await f.put(f.owner,p.upload_id,bad),400,'asset_format_invalid');
 const wrongZip=storedZip({...PPTX,'../escape.txt':'fixture'}),z=data(await f.init(f.owner,f.l,'pptx',wrongZip),201);
 code(await f.put(f.owner,z.upload_id,wrongZip),400,'asset_format_invalid');
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM lesson_assets WHERE lesson_id=?',[f.l]).n,1);
});
test('copy policy uses explicit current course authorization, not client blob IDs; authorized cloned references survive source deletion',async t=>{
 const f=await fixture(t),bytes=pdf();
 const source=await f.upload(f.admin,f.officialLesson,'pdf',bytes,{allow_cross_org_copy:false});
 code(await f.req(f.foreign,'POST','/api/org/courses/'+f.official+'/duplicate',{}),409,'asset_copy_restricted');
 assert.equal((await f.req(f.admin,'DELETE','/api/admin/assets/'+source.id)).statusCode,200);
 const allowed=await f.upload(f.admin,f.officialLesson,'pdf',bytes,{allow_cross_org_copy:true});
 const clone=data(await f.req(f.foreign,'POST','/api/org/courses/'+f.official+'/duplicate',{}),201);
 const detail=data(await f.req(f.foreign,'GET','/api/org/courses/'+clone.id)),copied=detail.lessons[0].assets[0];
 assert.equal(copied.attachment.sha256,allowed.attachment.sha256);assert.notEqual(copied.id,allowed.id);
 assert.equal((await f.req(f.owner,'GET','/api/org/assets/'+copied.id+'/download')).statusCode,404);
 assert.equal((await f.req(f.admin,'DELETE','/api/admin/assets/'+allowed.id)).statusCode,200);
 assert.equal((await f.req(f.foreign,'GET','/api/org/assets/'+copied.id+'/download')).statusCode,200);
 const forged=await f.req(f.owner,'POST','/api/org/lessons/'+f.l+'/assets',{title:'forgery',kind:'pdf',blob_id:row(f.db,'SELECT blob_id FROM lesson_assets WHERE id=?',[copied.id]).blob_id});
 assert.ok([400,403].includes(forged.statusCode),forged.body);
});
test('handoff only accesses exact live meeting resources; quota uses authorized course scope',async t=>{
 const f=await fixture(t),a=await f.upload(f.owner,f.l,'pdf',pdf()),other=await f.upload(f.owner,f.otherLesson,'pdf',pdf());
 run(f.db,"UPDATE course_series SET status='published' WHERE id=?",[f.c]);
 const c=insertRow(f.db,'classes',{org_id:f.a,teacher_id:f.teacher,name:'Fixture class',status:'active'});
 insertRow(f.db,'class_members',{class_id:c,user_id:f.student});
 const meeting=insertRow(f.db,'meetings',{org_id:f.a,class_id:c,lesson_id:f.l,opened_by:f.teacher,state:'live',join_code:'112233'});
 insertRow(f.db,'meeting_members',{meeting_id:meeting,user_id:f.student});
 const auth={authorization:f.token(f.student,{meeting_id:meeting,class_id:c})};
 assert.equal((await f.req(null,'GET','/api/org/assets/'+a.id+'/download',undefined,auth)).statusCode,403);
 const path='/api/org/meetings/'+meeting+'/assets/';
 assert.equal((await f.req(null,'GET',path+a.id+'/preview',undefined,auth)).statusCode,200);
 assert.equal((await f.req(null,'GET',path+other.id+'/preview',undefined,auth)).statusCode,404);
 const n=row(f.db,'SELECT COUNT(*) n FROM org_rate_events WHERE org_id=? AND scope=?',[f.a,'course_access']).n;assert.equal(n,1);
 run(f.db,"UPDATE meetings SET state='ended' WHERE id=?",[meeting]);
 assert.equal((await f.req(null,'GET',path+a.id+'/download',undefined,auth)).statusCode,401);
});
test('tampered bytes and symlink are never served; real backup and restore preserve authorized exact resource',async t=>{
 const f=await fixture(t,{disk:true}),bytes=pdf(),a=await f.upload(f.owner,f.l,'pdf',bytes);
 const info=row(f.db,'SELECT b.* FROM course_asset_blobs b JOIN lesson_assets a ON a.blob_id=b.id WHERE a.id=?',[a.id]);
 const location=path.join(f.cloudDir,'course-assets',info.storage_key,'original');
 assert.equal(sha(fs.readFileSync(location)),sha(bytes));
 fs.writeFileSync(location,Buffer.alloc(bytes.length,1));
 code(await f.req(f.owner,'GET','/api/org/assets/'+a.id+'/download'),409,'asset_integrity_failed');
 fs.writeFileSync(location,bytes);
 const outside=path.join(f.d,'outside-fixture');fs.writeFileSync(outside,bytes);fs.unlinkSync(location);fs.symlinkSync(outside,location);
 code(await f.req(f.owner,'GET','/api/org/assets/'+a.id+'/preview'),409,'asset_integrity_failed');fs.unlinkSync(location);fs.writeFileSync(location,bytes,{mode:0o600});
 const auth=f.token(f.owner);await f.close();
 const parent=temp(t),backup=path.join(parent,'backup'),restored=path.join(parent,'restored');createBackup({dataDir:f.d,out:backup,confirmServiceStopped:true});
 verifyBackup({backup});restoreBackup({backup,out:restored});
 const db=openDb(path.join(restored,'kaka.sqlite')),app=await buildApp({db,cloudDir:path.join(restored,'cloud')});
 t.after(async()=>{await app.close();db.close();});
 const r=await app.inject({method:'GET',url:'/api/org/assets/'+a.id+'/download',headers:{authorization:auth}});assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.rawPayload,bytes);
});

test('reservation optionally pins exact bytes, and every successful upload replay verifies the original digest',async t=>{
 const f=await fixture(t),bytes=pdf(),different=Buffer.from(bytes);different[30]^=1;
 const key='stable-exact-digest-0001',first=data(await f.init(f.owner,f.l,'pdf',bytes,{request_id:key,sha256:sha(bytes)}),201);
 code(await f.init(f.owner,f.l,'pdf',bytes,{request_id:key,sha256:sha(different)}),409,'asset_upload_conflict');
 assert.equal(first.sha256,null);
 code(await f.put(f.owner,first.upload_id,different),409,'asset_upload_digest_mismatch');
 assert.equal(data(await f.req(f.owner,'GET','/api/org/asset-uploads/'+first.upload_id)).status,'failed');
 const second=data(await f.init(f.owner,f.l,'pdf',bytes,{sha256:sha(bytes)}),201);
 const done=data(await f.put(f.owner,second.upload_id,bytes));assert.equal(done.sha256,sha(bytes));assert.equal(done.cleanup_pending,false);
 assert.equal(data(await f.put(f.owner,second.upload_id,bytes)).asset_id,done.asset_id);
 code(await f.put(f.owner,second.upload_id,different),409,'asset_upload_digest_mismatch');
 const old=data(await f.init(f.owner,f.l,'pdf',bytes),201);assert.equal(data(await f.put(f.owner,old.upload_id,bytes)).sha256,sha(bytes));
 const result=await f.req(f.owner,'GET','/api/org/assets/'+done.asset_id+'/download');assert.deepEqual(result.rawPayload,bytes);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM lesson_assets WHERE lesson_id=?',[f.l]).n,2);
});

test('real synthetic PNG, JPEG and silent H.264 MP4 are verified as their own containers and returned unmodified',async t=>{
 const f=await fixture(t);
 for(const [format,original,mime] of [['png',png,'image/png'],['jpeg',jpeg,'image/jpeg'],['mp4',mp4,'video/mp4']]){
   const a=await f.upload(f.owner,f.l,format,original,{sha256:sha(original)});
   assert.equal(a.attachment.mime,mime);
   const r=await f.req(f.owner,'GET','/api/org/assets/'+a.id+'/preview');
   assert.equal(r.statusCode,200,r.body);assert.equal(r.headers['content-type'],mime);assert.deepEqual(r.rawPayload,original);
 }
 for(const [format,bytes] of [['png',Buffer.concat([png,Buffer.from('<html>')])],['jpeg',Buffer.concat([jpeg,Buffer.from('<html>')])],['mp4',Buffer.from(mp4.subarray(0,28))],['pptx',storedZip({...PPTX,'ppt/vbaProject.bin':'unsafe synthetic marker'})]]){
   const p=data(await f.init(f.owner,f.l,format,bytes),201);code(await f.put(f.owner,p.upload_id,bytes),400,'asset_format_invalid');
 }
 code(await f.init(f.owner,f.l,'mp4',mp4,{size_bytes:100*1024*1024+1}),413,'asset_too_large');
});
test('pending slots bounded, failed upload cleans exact files, uncertain orphan and expired writer retain physical quota',async t=>{
 const f=await fixture(t),bytes=pdf();
 const held=[];for(let i=0;i<4;i++)held.push(data(await f.init(f.owner,f.l,'pdf',bytes),201));
 code(await f.init(f.owner,f.l,'pdf',bytes),409,'asset_quota_exceeded');
 const bad=Buffer.alloc(bytes.length,7);code(await f.put(f.owner,held[0].upload_id,bad),400,'asset_format_invalid');
 assert.equal(row(f.db,'SELECT retained_bytes FROM course_asset_uploads WHERE upload_id=?',[held[0].upload_id]).retained_bytes,0);
 assert.equal(fs.existsSync(path.join(f.cloudDir,'course-assets',held[0].upload_id)),false);
 const reservation=data(await f.init(f.owner,f.l,'pdf',bytes),201),dir=path.join(f.cloudDir,'course-assets',reservation.upload_id);
 // A preexisting unexpected directory is quarantined, never erased.
 fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'unknown'),Buffer.from('fixture'));
 code(await f.put(f.owner,reservation.upload_id,bytes),409,'asset_integrity_failed');
 assert.equal(row(f.db,'SELECT retained_bytes FROM course_asset_uploads WHERE upload_id=?',[reservation.upload_id]).retained_bytes,bytes.length);
 assert.equal(data(await f.req(f.owner,'GET','/api/org/asset-uploads/'+reservation.upload_id)).cleanup_pending,true);
 assert.equal(fs.readFileSync(path.join(dir,'unknown'),'utf8'),'fixture');
 // A synthetic crashed writer plus other recorded physical holdings consume
 // capacity even after the writer's reservation expires; no disk-sized fixture.
 const n=Date.now(),MiB=1024*1024;
 insertRow(f.db,'course_asset_uploads',{upload_id:'1'.repeat(32),actor_id:f.owner,actor_org_id:f.a,owner_org_id:f.a,lesson_id:f.l,request_digest:'2'.repeat(64),intent_hash:'3'.repeat(64),filename:'large.pdf',title:'Fixture',asset_group:'Help',sort:0,format:'pdf',size_bytes:32*MiB,allow_cross_org_copy:0,status:'writing',created_ms:n-1000,expires_ms:n-1,retained_bytes:32*MiB});
 for(let i=0;i<20;i++)insertRow(f.db,'course_asset_blobs',{storage_key:(i+100).toString(16).padStart(32,'0'),owner_org_id:f.a,filename:'old.mp4',format:'mp4',mime:'video/mp4',size_bytes:100*MiB,sha256:'4'.repeat(64),allow_cross_org_copy:0,state:'retired',created_by:f.owner,created_at:new Date().toISOString(),retired_at:new Date().toISOString()});
 code(await f.init(f.owner,f.otherLesson,'pdf',bytes,{size_bytes:20*MiB}),409,'asset_quota_exceeded');
 // init rejection is atomic; a subsequent smaller valid reservation persists expiration.
 const small=data(await f.init(f.owner,f.otherLesson,'pdf',bytes),201);
 assert.equal(row(f.db,'SELECT status FROM course_asset_uploads WHERE upload_id=?',['1'.repeat(32)]).status,'expired');
 assert.equal(data(await f.req(f.owner,'GET','/api/org/asset-uploads/'+small.upload_id)).status,'pending');
});
test('v20 migration preserves legacy metadata without granting file access, with immutable upload proof and idempotent reopen',async t=>{
 const f=await fixture(t,{disk:true});
 const legacy=insertRow(f.db,'lesson_assets',{lesson_id:f.l,title:'Legacy item',kind:'pdf',file_path:'/synthetic/private/name.pdf',url:'https://fixture.invalid/path',content:'Legacy description'});
 await f.close();
 const { DatabaseSync }=await import('node:sqlite');
 let db=new DatabaseSync(f.file);
 for(const r of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'private_asset_%'").all())db.exec('DROP TRIGGER '+r.name);
 db.exec('DROP INDEX idx_lesson_asset_blob; DROP INDEX idx_lesson_asset_preview_blob; ALTER TABLE lesson_assets DROP COLUMN blob_id; ALTER TABLE lesson_assets DROP COLUMN preview_blob_id; DROP TABLE course_asset_uploads; DROP TABLE course_asset_blobs; PRAGMA user_version=20;');
 db.close();
 db=openDb(f.file);
 assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);
 const item=row(db,'SELECT * FROM lesson_assets WHERE id=?',[legacy]);
 assert.equal(item.file_path,'/synthetic/private/name.pdf');assert.equal(item.content,'Legacy description');assert.equal(item.blob_id,null);assert.equal(item.preview_blob_id,null);
 assert.equal(row(db,'SELECT COUNT(*) n FROM course_asset_blobs').n,0);
 const app=await buildApp({db,cloudDir:f.cloudDir}),auth='Bearer '+signToken(row(db,'SELECT * FROM users WHERE id=?',[f.owner]));
 let r=await app.inject({url:'/api/org/assets/'+legacy+'/download',headers:{authorization:auth}});assert.equal(r.statusCode,404);
 r=await app.inject({url:'/api/org/courses/'+f.c,headers:{authorization:auth}});
 const dto=data(r).lessons[0].assets[0];assert.equal(dto.attachment,null);assert.equal(dto.file_path,null);assert.equal(dto.legacy_path_present,true);
 await app.close();db.close();
 db=openDb(f.file);assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);assert.equal(row(db,'SELECT title FROM lesson_assets WHERE id=?',[legacy]).title,'Legacy item');db.close();
});
