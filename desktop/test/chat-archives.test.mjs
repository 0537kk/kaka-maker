import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {accountStorage}=require('../electron/account-storage.cjs');
const {CHAT_ARCHIVE_LIMITS,currentChatState,readCurrentChat,encodeCurrentMessages,listChatArchives,readChatArchive,startNewChat,hasPendingChatArchive,recoverChatArchive,recoverAccountChatArchives}=require('../electron/chat-archives.cjs');
const {createCheckpoint,previewCheckpoint,restoreCheckpoint}=require('../electron/checkpoint-storage.cjs');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const org={id:13,status:'active'};
const user=(id)=>({id,org_id:13,role:'student',status:'active',capabilities:['work.read','work.manage']});
const msg=(content,role='user')=>({role,content,at:'2026-12-29T12:00:00.000Z'});
const raw=' [ \n { "content": "你好\\n旧内容", "at":"2026-12-29T12:00:00.000Z", "role":"user" }, {"role":"assistant","content":"<script>普通历史文本</script>","at":"旧日期"} ] \n ';
const expectCode=code=>e=>e?.code===code;
const read=(at)=>fs.readFileSync(at,'utf8');
function fixture(t){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-chat-archives-'));t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
 const a=accountStorage(tmp,'https://test.invalid',user(1),org),b=accountStorage(tmp,'https://test.invalid',user(2),org),id='p-test';
 const root=path.join(a.projects,id),other=path.join(b.projects,id);
 for(const p of [root,other]){fs.mkdirSync(p);fs.writeFileSync(path.join(p,'meta.json'),JSON.stringify({id,cloudWorkId:88,classroom:{meetingId:4}}));fs.writeFileSync(path.join(p,'index.html'),'old');}
 const current=path.join(root,'chats.json'),otherChat=path.join(other,'chats.json'),archives=path.join(a.root,'chat-archives',id);
 fs.writeFileSync(current,raw);fs.writeFileSync(otherChat,JSON.stringify([msg('另一账号私有历史')]));
 return {tmp,a,b,id,root,other,current,otherChat,archives};
}
function start(a,id,label='第一轮'){return startNewChat(a,id,{label,expectedCurrentHash:currentChatState(a,id).currentHash});}
test('完整原字节归档、精确SHA与只读详情，随后清空当前且不改项目身份和源码',t=>{
 const {a,id,root,current,archives}=fixture(t);
 const originalMeta=read(path.join(root,'meta.json'));
 assert.deepEqual(currentChatState(a,id),{currentHash:sha(raw),messageCount:2,hasMessages:true});
 assert.deepEqual(readCurrentChat(a,id).messages,JSON.parse(raw));
 assert.deepEqual(listChatArchives(a,id),[]);
 const result=start(a,id);
 assert.equal(result.currentHash,sha('[]'));assert.equal(result.messageCount,0);
 const cp=result.archive;assert.match(cp.id,/^chat-[0-9a-f]{32}$/);assert.equal(cp.label,'第一轮');
 assert.equal(cp.messageCount,2);assert.equal(cp.contentHash,sha(raw));assert.ok(Number.isFinite(Date.parse(cp.createdAt)));
 assert.equal(read(path.join(archives,cp.id,'messages.json')),raw);
 assert.equal(read(current),'[]');assert.equal(read(path.join(root,'meta.json')),originalMeta);assert.equal(read(path.join(root,'index.html')),'old');
 assert.deepEqual(listChatArchives(a,id),[cp]);
 assert.deepEqual(readChatArchive(a,id,cp.id),{archive:cp,messages:JSON.parse(raw)});
 fs.writeFileSync(current,JSON.stringify([msg('第二轮')]));
 const second=start(a,id,'第二轮').archive;
 assert.notEqual(second.id,cp.id);assert.equal(listChatArchives(a,id).length,2);
 assert.deepEqual(readChatArchive(a,id,cp.id).messages,JSON.parse(raw));
 assert.equal(read(current),'[]');
});
test('空/缺失当前不会制造空历史，过时预览hash拒绝清空',t=>{
 const {a,id,current,archives}=fixture(t);
 const state=currentChatState(a,id);
 fs.writeFileSync(current,JSON.stringify([msg('new')]));
 assert.throws(()=>startNewChat(a,id,{label:'stale',expectedCurrentHash:state.currentHash}),expectCode('chat_archive_conflict'));
 assert.equal(JSON.parse(read(current))[0].content,'new');assert.equal(fs.existsSync(archives),false);
 fs.writeFileSync(current,' [ ] \n');const empty=start(a,id);
 assert.equal(empty.archive,null);assert.equal(empty.messageCount,0);assert.equal(empty.currentHash,sha(' [ ] \n'));assert.equal(read(current),' [ ] \n');
 fs.unlinkSync(current);const missing=start(a,id);
 assert.deepEqual(missing,{archive:null,currentHash:sha('[]'),messageCount:0});
 assert.deepEqual(listChatArchives(a,id),[]);
});
test('损坏、重复键、未知角色/字段、超限或坏UTF8不被当成空历史，也不会修改文件',t=>{
 const {a,id,current,archives}=fixture(t);
 for(const data of [
  '{broken', '{}',
  '[{"role":"user","role":"assistant","content":"x","at":"t"}]',
  '[{"role":"system","content":"x","at":"t"}]',
  '[{"role":"user","content":"x","at":"t","extra":{}}]',
  '[{"role":"user","content":"x","at":1}]',
  JSON.stringify(Array.from({length:201},()=>msg('x'))),
  JSON.stringify([msg('x'.repeat(80001))]),
  Buffer.from([0xff]),
 ]){
  fs.writeFileSync(current,data);
  assert.throws(()=>readCurrentChat(a,id),e=>['chat_archive_corrupt','chat_archive_limit'].includes(e.code));
  assert.throws(()=>startNewChat(a,id,{label:'bad',expectedCurrentHash:sha(data)}),e=>['chat_archive_corrupt','chat_archive_limit'].includes(e.code));
  assert.deepEqual(fs.readFileSync(current),Buffer.isBuffer(data)?data:Buffer.from(data));
 }
 fs.closeSync(fs.openSync(current,'w'));fs.truncateSync(current,CHAT_ARCHIVE_LIMITS.maxBytes+1);
 assert.throws(()=>readCurrentChat(a,id),expectCode('chat_archive_limit'));
 assert.equal(fs.existsSync(archives),false);
 assert.equal(encodeCurrentMessages([msg('ok')]).toString(),JSON.stringify([msg('ok')],null,2));
 assert.throws(()=>encodeCurrentMessages(Array.from({length:201},()=>msg('x'))),expectCode('chat_archive_limit'));
 assert.throws(()=>encodeCurrentMessages([{role:'user',content:'ok',at:'x',extra:1}]),expectCode('chat_archive_invalid'));
 assert.throws(()=>encodeCurrentMessages(Array(2)),expectCode('chat_archive_invalid'));
});
test('仅已验证账户及当前项目，跨账号/猜ID/软硬链/伪造storage均拒绝',t=>{
 const {a,b,id,root,current,otherChat,archives}=fixture(t);
 const cp=start(a,id).archive;
 assert.deepEqual(listChatArchives(b,id),[]);
 assert.throws(()=>readChatArchive(b,id,cp.id),expectCode('chat_archive_missing'));
 assert.throws(()=>listChatArchives({...a},id),expectCode('chat_archive_unsafe'));
 assert.throws(()=>listChatArchives(a,'../'+id),expectCode('chat_archive_invalid'));
 assert.throws(()=>readChatArchive(a,id,'../'+cp.id),expectCode('chat_archive_invalid'));
 fs.unlinkSync(current);fs.symlinkSync(otherChat,current);
 assert.throws(()=>readCurrentChat(a,id),expectCode('chat_archive_unsafe'));
 fs.unlinkSync(current);fs.linkSync(otherChat,current);
 assert.throws(()=>currentChatState(a,id),expectCode('chat_archive_unsafe'));fs.unlinkSync(current);
 assert.equal(JSON.parse(read(otherChat))[0].content,'另一账号私有历史');
 const source=path.join(archives,cp.id,'messages.json');fs.unlinkSync(source);fs.symlinkSync(otherChat,source);
 assert.throws(()=>readChatArchive(a,id,cp.id),e=>['chat_archive_unsafe','chat_archive_corrupt'].includes(e.code));
});
test('历史清单和内容篡改拒绝，不覆盖当前聊天',t=>{
 const {a,id,current,archives}=fixture(t);
 const cp=start(a,id).archive,dir=path.join(archives,cp.id);
 fs.writeFileSync(current,JSON.stringify([msg('current')]));
 fs.writeFileSync(path.join(dir,'messages.json'),raw.replace('旧内容','新内容'));
 assert.throws(()=>readChatArchive(a,id,cp.id),expectCode('chat_archive_corrupt'));
 fs.writeFileSync(path.join(dir,'messages.json'),raw);
 const manifestPath=path.join(dir,'manifest.json');
 const manifest=JSON.parse(read(manifestPath));manifest.projectId='p-other';fs.writeFileSync(manifestPath,JSON.stringify(manifest));
 assert.throws(()=>listChatArchives(a,id),expectCode('chat_archive_corrupt'));
 assert.equal(JSON.parse(read(current))[0].content,'current');
});
test('归档准备阶段写盘故障不清空且不发布半归档',t=>{
 const {a,id,current,archives}=fixture(t);
 const native=fs.openSync;let triggered=false;
 fs.openSync=(at,...args)=>{
  if(typeof at==='string'&&at.includes('.build-')&&at.endsWith('manifest.json')){triggered=true;throw Object.assign(new Error('disk full'),{code:'ENOSPC'});}
  return native(at,...args);
 };
 try{assert.throws(()=>start(a,id));}finally{fs.openSync=native;}
 assert.equal(triggered,true);assert.equal(read(current),raw);assert.deepEqual(listChatArchives(a,id),[]);
 assert.equal(hasPendingChatArchive(a,id),false);
 assert.equal(fs.readdirSync(archives).some(n=>n.startsWith('chat-')),false);
});
function crash(t,f,point){
 const {a,tmp,id,current}=f;
 const script=`
 const fs=require('node:fs'),path=require('node:path');
 const {accountStorage}=require(${JSON.stringify(require.resolve('../electron/account-storage.cjs'))});
 const {startNewChat,currentChatState}=require(${JSON.stringify(require.resolve('../electron/chat-archives.cjs'))});
 const a=accountStorage(${JSON.stringify(tmp)},'https://test.invalid',${JSON.stringify(user(1))},${JSON.stringify(org)});
 const native=fs.renameSync;
 fs.renameSync=(src,dst,...args)=>{const out=native(src,dst,...args);
  if(${point==='pending'?"path.basename(dst)==='.pending'":point==='published'?"path.basename(src)==='archive'&&path.basename(dst).startsWith('chat-')":"dst==="+JSON.stringify(current)})process.exit(72);
  return out;
 };
 startNewChat(a,${JSON.stringify(id)},{label:'crash',expectedCurrentHash:currentChatState(a,${JSON.stringify(id)}).currentHash});
 `;
 const child=spawnSync(process.execPath,['-e',script],{encoding:'utf8'});assert.equal(child.status,72,child.stderr);
 assert.equal(hasPendingChatArchive(a,id),true);
}
for(const point of ['pending','published','cleared'])test('真实进程中断 '+point+'，恢复日志仅完成一次原子归档',t=>{
 const f=fixture(t),{a,id,current,archives}=f;
 crash(t,f,point);
 assert.equal(read(current),point==='cleared'?'[]':raw);
 if(point!=='cleared')assert.equal(JSON.parse(read(current)).length,2);
 assert.throws(()=>listChatArchives(a,id),expectCode('chat_archive_recovery_required'));
 assert.throws(()=>readCurrentChat(a,id),expectCode('chat_archive_recovery_required'));
 assert.equal(read(current),point==='cleared'?'[]':raw);
 assert.deepEqual(recoverAccountChatArchives(a),{recovered:[id],blocked:[]});
 assert.equal(hasPendingChatArchive(a,id),false);assert.equal(recoverChatArchive(a,id),false);
 assert.equal(read(current),'[]');
 const items=listChatArchives(a,id);assert.equal(items.length,1);assert.equal(read(path.join(archives,items[0].id,'messages.json')),raw);
 assert.deepEqual(readChatArchive(a,id,items[0].id).messages,JSON.parse(raw));
 assert.equal(start(a,id).archive,null);assert.equal(listChatArchives(a,id).length,1);
});
test('遗留恢复时当前已变化则保留双份、拒清空；其他项目不受阻',t=>{
 const f=fixture(t),{a,id,current,archives}=f;crash(t,f,'published');
 const changed=JSON.stringify([msg('变化的当前')]);fs.writeFileSync(current,changed);
 const result=recoverAccountChatArchives(a);
 assert.deepEqual(result.recovered,[]);assert.equal(result.blocked.length,1);assert.equal(result.blocked[0].projectId,id);
 assert.equal(result.blocked[0].code,'chat_archive_recovery_required');
 assert.throws(()=>recoverChatArchive(a,id),expectCode('chat_archive_recovery_required'));
 assert.equal(read(current),changed);
 const arch=fs.readdirSync(archives).find(n=>n.startsWith('chat-'));assert.equal(read(path.join(archives,arch,'messages.json')),raw);
 const id2='p-second',root2=path.join(a.projects,id2);fs.mkdirSync(root2);fs.writeFileSync(path.join(root2,'meta.json'),JSON.stringify({id:id2}));fs.writeFileSync(path.join(root2,'chats.json'),JSON.stringify([msg('第二项目')]));
 assert.equal(start(a,id2).archive.messageCount,1);
});
test('作品检查点回滚不会还原或上传聊天，归档和现有chats保留',t=>{
 const {a,id,root,current}=fixture(t);
 const checkpoint=createCheckpoint(a,id,{label:'初版'});
 const archived=start(a,id).archive;const newChat=JSON.stringify([msg('新会话')]);fs.writeFileSync(current,newChat);
 fs.writeFileSync(path.join(root,'index.html'),'new');
 const preview=previewCheckpoint(a,id,checkpoint.id);
 restoreCheckpoint(a,id,checkpoint.id,{expectedTreeHash:preview.currentTreeHash,expectedCheckpointHash:preview.checkpointTreeHash});
 assert.equal(read(path.join(root,'index.html')),'old');assert.equal(read(current),newChat);
 assert.deepEqual(readChatArchive(a,id,archived.id).messages,JSON.parse(raw));assert.equal(listChatArchives(a,id).length,1);
});

test('恢复前已发布的归档被篡改则绝不清除仍存在的当前聊天',t=>{
 const f=fixture(t),{a,id,current,archives}=f;crash(t,f,'published');
 const arch=fs.readdirSync(archives).find(n=>n.startsWith('chat-'));
 fs.writeFileSync(path.join(archives,arch,'messages.json'),raw.replace('旧内容','新内容'));
 assert.throws(()=>recoverChatArchive(a,id),expectCode('chat_archive_recovery_required'));
 assert.equal(read(current),raw);assert.equal(hasPendingChatArchive(a,id),true);
});
