import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {openDb,row} from '../src/db.js';
import {seedDatabase} from '../src/seed.js';
import {buildApp} from '../src/app.js';
function crc(b){let c=0xffffffff;for(const v of b){c^=v;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;}
export function zip(entries){
 const locals=[],central=[];let off=0,cdsize=0;
 for(const [n,text] of entries){const name=Buffer.from(n),b=Buffer.from(text),a=Buffer.alloc(30),d=Buffer.alloc(46);
  a.writeUInt32LE(0x04034b50);a.writeUInt16LE(20,4);a.writeUInt32LE(crc(b),14);a.writeUInt32LE(b.length,18);a.writeUInt32LE(b.length,22);a.writeUInt16LE(name.length,26);
  d.writeUInt32LE(0x02014b50);d.writeUInt16LE(20,4);d.writeUInt16LE(20,6);d.writeUInt32LE(crc(b),16);d.writeUInt32LE(b.length,20);d.writeUInt32LE(b.length,24);d.writeUInt16LE(name.length,28);d.writeUInt32LE(off,42);
  locals.push(a,name,b);central.push(d,name);off+=a.length+name.length+b.length;cdsize+=d.length+name.length;
 }
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(cdsize,12);end.writeUInt32LE(off,16);
 return Buffer.concat([...locals,...central,end]);
}
const docx=(external=false)=>zip([
 ['[Content_Types].xml','<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
 ['_rels/.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
 ['word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>真实星球轨道</w:t></w:r></w:p><w:p><w:r><w:t>真实磁力规律</w:t></w:r></w:p></w:body></w:document>'],
 ...(external?[['word/_rels/document.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="x" Type="x" Target="https://example.invalid" TargetMode="External"/></Relationships>']]:[])
]);
export function pdf(first='Planet orbit',second='Magnet field'){
 const stream=t=>{const x=t?'BT /F1 16 Tf 72 700 Td ('+t+') Tj ET':'';return '<< /Length '+x.length+' >>\nstream\n'+x+'\nendstream';};
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',stream(first),stream(second)];
 let raw='%PDF-1.4\n',offsets=[0];for(let i=0;i<objects.length;i++){offsets.push(raw.length);raw+=(i+1)+' 0 obj\n'+objects[i]+'\nendobj\n';}
 const x=raw.length;raw+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+x+'\n%%EOF\n';return Buffer.from(raw);
}
test('genuine bounded DOCX and PDF plaintext with actual paragraph/page positions; no external relations or scanned OCR',async()=>{
 const {extractKnowledgeFile}=await import('../src/knowledge-file-import.js');
 const d=await extractKnowledgeFile(docx(),'docx');assert.equal(d.content,'真实星球轨道\n\n真实磁力规律');assert.deepEqual(d.segments.map(s=>[s.unit,s.index,d.content.slice(s.start,s.end)]),[['paragraph',1,'真实星球轨道'],['paragraph',2,'真实磁力规律']]);
 const p=await extractKnowledgeFile(pdf(),'pdf');assert.equal(p.content,'Planet orbit\n\nMagnet field');assert.deepEqual(p.segments.map(s=>[s.unit,s.index,p.content.slice(s.start,s.end)]),[['page',1,'Planet orbit'],['page',2,'Magnet field']]);
 await assert.rejects(()=>extractKnowledgeFile(docx(true),'docx'),e=>e.code==='knowledge_file_invalid');
 await assert.rejects(()=>extractKnowledgeFile(pdf('',''),'pdf'),e=>e.code==='knowledge_pdf_no_text');
 await assert.rejects(()=>extractKnowledgeFile(Buffer.from('not pdf'),'pdf'));
 const txt=await extractKnowledgeFile(Buffer.from('第一段\n\n第二段\n'),'txt');assert.equal(txt.content,'第一段\n\n第二段');assert.deepEqual(txt.segments.map(s=>s.index),[1,3]);
});
test('actual manager import preview then exact commit revokes student visibility, tenant guard and real source reference',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-import-test-')),cloudDir=path.join(dir,'cloud'),db=openDb(path.join(dir,'test.sqlite'));seedDatabase(db,cloudDir);const app=await buildApp({db,cloudDir});
 t.after(async()=>{await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true});});
 const call=async(method,url,token,payload)=>{const r=await app.inject({method,url,headers:token?{authorization:'Bearer '+token}:{},payload});return {status:r.statusCode,json:r.json()};};
 const login=async(account,password)=>(await call('POST','/api/auth/login',null,{account,password})).json.token;
 const admin=await login('13800000099','KakaDevOnlyFixture!2026'),teacher=await login('13800000002','teacher123'),student=await login('13800000003','student123'),foreign=await login('13800000010','org123456');
 const create=await call('POST','/api/admin/knowledge-bases',admin,{name:'合成文档库',org_id:1,status:'published',agent_enabled:true,student_visible:true,confirm_student_safe:true});assert.equal(create.status,201,JSON.stringify(create.json));const kb=create.json.data.id;
 const body={kb_id:kb,title:'真实教学PDF',format:'pdf',content_base64:pdf().toString('base64'),confirmed:true};
 const count=()=>row(db,'SELECT COUNT(*) n FROM knowledge_docs WHERE kb_id=?',[kb]).n;
 assert.equal((await call('POST','/api/org/knowledge-docs/import-preview',teacher,body)).status,403);
 assert.equal((await call('POST','/api/org/knowledge-docs/import-preview',foreign,body)).status,404);
 const preview=await call('POST','/api/admin/knowledge-docs/import-preview',admin,body);assert.equal(preview.status,200,JSON.stringify(preview.json));assert.equal(count(),0);assert.equal(preview.json.data.content,'Planet orbit\n\nMagnet field');
 const commit={kb_id:kb,preview_id:preview.json.data.preview_id,expected_digest:preview.json.data.digest,confirm_import:true};
 assert.equal((await call('POST','/api/admin/knowledge-docs/import',admin,{...commit,expected_digest:'0'.repeat(64)})).status,409);assert.equal(count(),0);
 const imported=await call('POST','/api/admin/knowledge-docs/import',admin,commit);assert.equal(imported.status,201,JSON.stringify(imported.json));assert.equal(count(),1);assert.equal(imported.json.data.student_visibility_revoked,true);
 const r=await call('POST','/api/org/knowledge/search',teacher,{query:'Magnet',kb_ids:[kb]});assert.equal(r.status,200,JSON.stringify(r.json));const item=r.json.data.results[0];assert.equal(item.excerpt,'Magnet field');assert.deepEqual(item.source,{format:'pdf',unit:'page',index:2});
 const resolved=await call('POST','/api/org/knowledge/resolve',teacher,{references:[item.ref]});assert.deepEqual(resolved.json.data.results[0].source,item.source);
 assert.equal((await call('POST','/api/org/knowledge/search',student,{query:'Magnet',kb_ids:[kb]})).status,404);
 const id=imported.json.data.id;await call('PUT','/api/admin/knowledge-docs/'+id,admin,{content:'Modified magnet data'});
 assert.equal((await call('POST','/api/org/knowledge/resolve',teacher,{references:[item.ref]})).status,409);
 const changed=await call('POST','/api/org/knowledge/search',teacher,{query:'magnet',kb_ids:[kb]});assert.equal(changed.json.data.results[0].source,undefined);
});
