// The project chat archive is strictly local and account-scoped. The main
// process supplies a verified accountStorage after draining all project
// writers. An archived transcript is plain data, never an engine prompt.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {TextDecoder}=require('node:util');
const {isVerifiedAccountStorage,safeAccountPath}=require('./account-storage.cjs');

const CHAT_ARCHIVE_LIMITS=Object.freeze({messageCount:200,contentChars:80000,atChars:1024,maxBytes:32*1024*1024});
const MAX_ARCHIVES=1024,MAX_PROJECTS=4096,MAX_META=1024*1024;
const PROJECT=/^[a-z0-9][a-z0-9-]{0,63}$/,ARCHIVE=/^chat-[0-9a-f]{32}$/,HASH=/^[0-9a-f]{64}$/,RANDOM=/^[0-9a-f]{32}$/;
const RESIDUE=/^\.(?:build|done)-[0-9a-f]{32}$/;
const EMPTY=Buffer.from('[]'),sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex'),EMPTY_HASH=sha(EMPTY);
const random=()=>crypto.randomBytes(16).toString('hex');
const compare=(a,b)=>a<b?-1:a>b?1:0;
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
function fail(code,message){const e=new Error(message);e.code=code;throw e;}
function check(ok,code,message){if(!ok)fail(code,message);}
function knownError(e){return typeof e?.code==='string'&&e.code.startsWith('chat_archive_');}
function projectId(id){check(typeof id==='string'&&PROJECT.test(id),'chat_archive_invalid','作品标识无效。');return id;}
function archiveId(id){check(typeof id==='string'&&ARCHIVE.test(id),'chat_archive_invalid','历史会话标识无效。');return id;}
function account(storage){check(isVerifiedAccountStorage(storage),'chat_archive_unsafe','当前没有已验证的本机账号。');}
function safe(storage,dest,mustExist=false){
  account(storage);
  try{return safeAccountPath(storage,dest,{mustExist});}
  catch{fail('chat_archive_unsafe','会话目录包含不安全路径、链接或特殊文件。');}
}
function stat(storage,at){
  safe(storage,at);
  try{
    const st=fs.lstatSync(at);
    check(st.isDirectory()||(st.isFile()&&st.nlink===1),'chat_archive_unsafe','会话文件不能为链接或特殊文件。');
    return st;
  }catch(e){if(e.code==='ENOENT')return null;throw e;}
}
function syncDir(at){
  // Node has no directory fsync on Windows. Same-volume atomic replacement
  // and the journal still protect process interruption (not an absolute
  // hardware-power-loss guarantee).
  if(process.platform==='win32')return;
  const fd=fs.openSync(at,fs.constants.O_RDONLY);
  try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
function directory(storage,at,create=false){
  let st=stat(storage,at);
  if(!st&&create){fs.mkdirSync(at,{mode:0o700});syncDir(path.dirname(at));st=stat(storage,at);}
  if(!st)return null;
  check(st.isDirectory(),'chat_archive_unsafe','会话目录结构无效。');
  return at;
}
function accountArchiveRoot(storage,create=false){
  account(storage);return directory(storage,path.join(storage.root,'chat-archives'),create);
}
function archiveRoot(storage,id,create=false){
  projectId(id);const root=accountArchiveRoot(storage,create);
  return root?directory(storage,path.join(root,id),create):null;
}
function entries(storage,root,max){
  safe(storage,root,true);const names=[],d=fs.opendirSync(root);
  try{for(let e;(e=d.readSync());){names.push(e.name);check(names.length<=max,'chat_archive_limit','本机会话目录数量超过安全上限，既有历史不会被删除。');}}
  finally{d.closeSync();}
  return names.sort(compare);
}
function sameStat(a,b){return a&&b&&a.isFile()&&b.isFile()&&a.nlink===1&&b.nlink===1&&a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;}
function readBytes(storage,file,max,{missing=false,code='chat_archive_limit'}={}){
  const before=stat(storage,file);
  if(!before&&missing)return null;
  check(before?.isFile(),'chat_archive_corrupt','会话文件缺失或结构损坏。');
  check(Number.isSafeInteger(before.size)&&before.size>=0&&before.size<=max,code,'会话文件超过安全读取上限。');
  safe(storage,file,true);const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{
    check(sameStat(before,fs.fstatSync(fd)),'chat_archive_conflict','读取期间会话文件发生变化。');
    const bytes=Buffer.alloc(before.size);
    for(let offset=0;offset<bytes.length;){
      const n=fs.readSync(fd,bytes,offset,bytes.length-offset,offset);
      check(n>0,'chat_archive_conflict','读取期间会话文件发生变化。');offset+=n;
    }
    check(sameStat(before,fs.fstatSync(fd))&&sameStat(before,stat(storage,file)),'chat_archive_conflict','读取期间会话文件发生变化。');
    return bytes;
  }finally{fs.closeSync(fd);}
}
function utf8(bytes){
  try{return decoder.decode(bytes);}
  catch{fail('chat_archive_corrupt','会话文件不是有效 UTF-8 文本。');}
}
function project(storage,id){
  account(storage);projectId(id);
  const root=path.join(storage.projects,id);
  check(directory(storage,root),'chat_archive_missing','作品不存在或已被删除。');
  const meta=readBytes(storage,path.join(root,'meta.json'),MAX_META,{code:'chat_archive_corrupt'});
  let data;try{data=JSON.parse(utf8(meta));}catch{/* fail closed */}
  check(data&&data.id===id,'chat_archive_unsafe','作品身份无效，不能访问会话历史。');
  return root;
}

// Our persisted messages are a flat JSON array of role/content/at strings.
// Parse that precise grammar rather than accepting duplicate fields, arbitrary
// nested objects, unknown roles or silent JSON.parse last-key-wins behaviour.
// The raw original bytes, spaces and string escaping, are never rewritten.
class FlatReader{
  constructor(bytes){this.text=utf8(bytes);this.pos=0;}
  whitespace(){while([' ','\t','\r','\n'].includes(this.text[this.pos]))this.pos++;}
  peek(){this.whitespace();return this.text[this.pos];}
  expect(c){this.whitespace();check(this.text[this.pos]===c,'chat_archive_corrupt','会话 JSON 结构损坏。');this.pos++;}
  string(max,code='chat_archive_corrupt'){
    this.whitespace();const start=this.pos;
    check(this.text[this.pos++]==='"','chat_archive_corrupt','会话字段必须为字符串。');
    let closed=false;
    while(this.pos<this.text.length){
      const ch=this.text[this.pos++];
      if(ch==='"'){closed=true;break;}
      if(ch==='\\')this.pos++;
      check(this.pos-start<=max*6+2,code,'会话文本字段超出安全长度。');
    }
    check(closed,'chat_archive_corrupt','会话字符串未结束。');
    let value;try{value=JSON.parse(this.text.slice(start,this.pos));}catch{fail('chat_archive_corrupt','会话字符串编码无效。');}
    check(typeof value==='string'&&value.length<=max,code,'会话文本字段超出安全长度。');
    return value;
  }
  integer(){
    this.whitespace();const start=this.pos;
    while(this.pos<this.text.length&&this.text.charCodeAt(this.pos)>=48&&this.text.charCodeAt(this.pos)<=57){
      this.pos++;check(this.pos-start<=16,'chat_archive_corrupt','历史清单数字无效。');
    }
    const token=this.text.slice(start,this.pos),n=Number(token);
    check(/^(0|[1-9]\d*)$/.test(token)&&Number.isSafeInteger(n),'chat_archive_corrupt','历史清单数字无效。');return n;
  }
  object(fields){
    const result={};this.expect('{');
    if(this.peek()!=='}'){
      for(;;){
        const key=this.string(32);
        check(Object.prototype.hasOwnProperty.call(fields,key)&&!Object.prototype.hasOwnProperty.call(result,key),'chat_archive_corrupt','会话字段未知或重复。');
        this.expect(':');const spec=fields[key];
        result[key]=spec==='integer'?this.integer():this.string(spec.max,spec.code);
        if(this.peek()!==',')break;
        this.expect(',');
      }
    }
    this.expect('}');
    check(Object.keys(result).length===Object.keys(fields).length,'chat_archive_corrupt','会话字段不完整。');
    return result;
  }
  finish(){this.whitespace();check(this.pos===this.text.length,'chat_archive_corrupt','会话 JSON 有额外内容。');}
}
const MESSAGE_FIELDS=Object.freeze({
  role:{max:16},
  content:{max:CHAT_ARCHIVE_LIMITS.contentChars,code:'chat_archive_limit'},
  at:{max:CHAT_ARCHIVE_LIMITS.atChars,code:'chat_archive_limit'},
});
function parseMessages(bytes){
  const reader=new FlatReader(bytes),messages=[];
  reader.expect('[');
  if(reader.peek()!==']'){
    for(;;){
      check(messages.length<CHAT_ARCHIVE_LIMITS.messageCount,'chat_archive_limit','当前会话超过200条消息，未清除任何内容。');
      const message=reader.object(MESSAGE_FIELDS);
      check(['user','assistant'].includes(message.role),'chat_archive_corrupt','会话消息角色无效。');
      messages.push(message);
      if(reader.peek()!==',')break;
      reader.expect(',');
    }
  }
  reader.expect(']');reader.finish();return messages;
}
function exactKeys(obj,keys){return obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).sort().join(',')===keys.slice().sort().join(',');}
function encodeCurrentMessages(messages){
  check(Array.isArray(messages),'chat_archive_invalid','聊天消息必须为数组。');
  check(messages.length<=CHAT_ARCHIVE_LIMITS.messageCount,'chat_archive_limit','当前会话最多200条消息，请先保存并新建会话，不会自动截断。');
  if(!messages.length)return Buffer.from(EMPTY);
  const chunks=[];let total=4; // "[\n" and "\n]"
  for(let i=0;i<messages.length;i++){
    check(Object.prototype.hasOwnProperty.call(messages,i),'chat_archive_invalid','聊天消息数组不能含空洞。');
    const m=messages[i];
    check(exactKeys(m,['role','content','at']),'chat_archive_invalid','会话消息格式无效。');
    const {role,content,at}=m;
    check(['user','assistant'].includes(role)&&typeof content==='string'&&typeof at==='string','chat_archive_invalid','会话消息格式无效。');
    check(content.length<=CHAT_ARCHIVE_LIMITS.contentChars&&at.length<=CHAT_ARCHIVE_LIMITS.atChars,'chat_archive_limit','会话消息过长，未保存或截断。');
    // Serialize one bounded object at a time; fail before allocating a giant
    // escaped JSON array. Keep existing pretty JSON encoding for normal saves.
    const chunk=JSON.stringify({role,content,at},null,2).split('\n').map(line=>'  '+line).join('\n');
    total+=Buffer.byteLength(chunk)+(i?2:0);
    check(total<=CHAT_ARCHIVE_LIMITS.maxBytes,'chat_archive_limit','当前会话超过32 MiB大小上限，未保存或截断。');
    chunks.push(chunk);
  }
  return Buffer.from('[\n'+chunks.join(',\n')+'\n]');
}
function loadCurrent(storage,id,includeData=false){
  const root=project(storage,id),file=path.join(root,'chats.json');
  const original=readBytes(storage,file,CHAT_ARCHIVE_LIMITS.maxBytes,{missing:true});
  const bytes=original??EMPTY,messages=parseMessages(bytes);
  return {root,file,exists:original!==null,currentHash:sha(bytes),messageCount:messages.length,hasMessages:messages.length>0,...(includeData?{bytes,messages}:{})};
}
function hasPendingChatArchive(storage,id){
  const root=archiveRoot(storage,id);return !!(root&&directory(storage,path.join(root,'.pending')));
}
function noPending(storage,id){
  check(!hasPendingChatArchive(storage,id),'chat_archive_recovery_required','已有一项未完成的会话归档；请先恢复，不会清除当前记录。');
}
function currentChatState(storage,id){
  noPending(storage,id);const {currentHash,messageCount,hasMessages}=loadCurrent(storage,id);
  return {currentHash,messageCount,hasMessages};
}
function readCurrentChat(storage,id){
  noPending(storage,id);const {currentHash,messageCount,hasMessages,messages}=loadCurrent(storage,id,true);
  return {currentHash,messageCount,hasMessages,messages};
}
function labelValue(value,code='chat_archive_invalid'){
  check(typeof value==='string'&&value.trim().length>0&&value.trim().length<=80&&!/[\x00-\x1f\x7f]/.test(value),code,'会话名称须为1–80字符单行文本。');return value.trim();
}
function isHash(value){return typeof value==='string'&&HASH.test(value);}
function isIso(value){return typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;}
const MANIFEST_FIELDS=Object.freeze({
  version:'integer',projectId:{max:64},id:{max:37},label:{max:80},createdAt:{max:32},messageCount:'integer',contentHash:{max:64},byteLength:'integer',
});
const JOURNAL_FIELDS=Object.freeze({
  version:'integer',projectId:{max:64},archiveId:{max:37},transaction:{max:32},contentHash:{max:64},messageCount:'integer',byteLength:'integer',
});
function readFlat(storage,at,fields){
  const reader=new FlatReader(readBytes(storage,at,16384,{code:'chat_archive_corrupt'}));const data=reader.object(fields);reader.finish();return data;
}
function dto(m){const {id,label,createdAt,messageCount,contentHash}=m;return {id,label,createdAt,messageCount,contentHash};}
function validManifest(m,id,sessionId){
  check(m.version===1&&m.projectId===id&&m.id===sessionId&&ARCHIVE.test(m.id)&&isIso(m.createdAt)&&isHash(m.contentHash)&&
    Number.isInteger(m.messageCount)&&m.messageCount>0&&m.messageCount<=CHAT_ARCHIVE_LIMITS.messageCount&&Number.isInteger(m.byteLength)&&m.byteLength>2&&m.byteLength<=CHAT_ARCHIVE_LIMITS.maxBytes&&labelValue(m.label,'chat_archive_corrupt')===m.label,
    'chat_archive_corrupt','会话历史清单损坏或身份不匹配。');
  return m;
}
function archiveAt(storage,dir,id,sessionId,verify=false){
  check(directory(storage,dir),'chat_archive_missing','历史会话不存在。');
  check(entries(storage,dir,3).join(',')==='manifest.json,messages.json','chat_archive_corrupt','历史会话文件布局损坏。');
  const manifest=validManifest(readFlat(storage,path.join(dir,'manifest.json'),MANIFEST_FIELDS),id,sessionId);
  const file=path.join(dir,'messages.json'),st=stat(storage,file);
  check(st?.isFile()&&st.size===manifest.byteLength,'chat_archive_corrupt','历史原文与清单字节数不符。');
  if(!verify)return {manifest};
  const bytes=readBytes(storage,file,CHAT_ARCHIVE_LIMITS.maxBytes,{code:'chat_archive_corrupt'});
  check(sha(bytes)===manifest.contentHash,'chat_archive_corrupt','历史原文哈希不符，未返回损坏的会话。');
  const messages=parseMessages(bytes);
  check(messages.length===manifest.messageCount,'chat_archive_corrupt','历史消息数量与清单不符。');
  return verify==='read'?{manifest,messages}:{manifest};
}
function storedArchive(storage,id,sessionId,verify=false){
  archiveId(sessionId);const root=archiveRoot(storage,id);
  check(root,'chat_archive_missing','历史会话不存在。');
  return archiveAt(storage,path.join(root,sessionId),id,sessionId,verify);
}
function listChatArchives(storage,id){
  noPending(storage,id);project(storage,id);const root=archiveRoot(storage,id);
  if(!root)return [];
  const records=[];
  for(const name of entries(storage,root,MAX_ARCHIVES+64)){
    if(RESIDUE.test(name)){check(directory(storage,path.join(root,name)),'chat_archive_corrupt','历史残留目录不安全。');continue;}
    check(ARCHIVE.test(name),'chat_archive_corrupt','历史目录包含未知条目。');
    records.push(dto(storedArchive(storage,id,name).manifest));
  }
  check(records.length<=MAX_ARCHIVES,'chat_archive_limit','历史数量超过安全列表上限。');
  return records.sort((a,b)=>compare(b.createdAt,a.createdAt)||compare(b.id,a.id));
}
function readChatArchive(storage,id,sessionId){
  archiveId(sessionId);noPending(storage,id);project(storage,id);
  const {manifest,messages}=storedArchive(storage,id,sessionId,'read');
  return {archive:dto(manifest),messages};
}
function durable(file,bytes){
  const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL,0o600);
  try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
function removeResidue(dir){
  // Only this transaction's own temporary/journal directories. Never a
  // published chat-<id> directory or the project's current chat.
  try{fs.rmSync(dir,{recursive:true,force:true});}catch{/* preserve residue */}
}
function checkTransaction(manifest,j){
  check(manifest.id===j.archiveId&&manifest.contentHash===j.contentHash&&manifest.messageCount===j.messageCount&&manifest.byteLength===j.byteLength,
    'chat_archive_recovery_required','会话归档与恢复日志不一致，已保留全部数据。');
}
function recoveryTransaction(storage,id){
  const root=archiveRoot(storage,id);if(!root)return null;
  const pending=path.join(root,'.pending');if(!directory(storage,pending))return null;
  try{
    const j=readFlat(storage,path.join(pending,'journal.json'),JOURNAL_FIELDS);
    check(j.version===1&&j.projectId===id&&ARCHIVE.test(j.archiveId)&&RANDOM.test(j.transaction)&&isHash(j.contentHash)&&j.contentHash!==EMPTY_HASH&&
      j.messageCount>0&&j.messageCount<=CHAT_ARCHIVE_LIMITS.messageCount&&j.byteLength>2&&j.byteLength<=CHAT_ARCHIVE_LIMITS.maxBytes,
      'chat_archive_recovery_required','会话恢复日志损坏，已保留当前及历史。');
    const names=entries(storage,pending,4);
    check(names.includes('journal.json')&&names.every(n=>['archive','empty.json','journal.json'].includes(n)),
      'chat_archive_recovery_required','会话恢复目录异常，已保留数据。');
    const staged=path.join(pending,'archive'),final=path.join(root,j.archiveId),emptyFile=path.join(pending,'empty.json');
    const stageExists=!!directory(storage,staged),finalExists=!!directory(storage,final);
    check(stageExists!==finalExists,'chat_archive_recovery_required','无法唯一确定已归档的会话，已保留数据。');
    const existing=archiveAt(storage,stageExists?staged:final,id,j.archiveId,true);
    checkTransaction(existing.manifest,j);
    const current=loadCurrent(storage,id);
    const old=current.exists&&current.currentHash===j.contentHash&&current.messageCount===j.messageCount;
    const cleared=current.exists&&current.currentHash===EMPTY_HASH;
    // Only the durable journal and exact original bytes authorize clearing.
    // A missing or edited current file is ambiguous, not an empty success.
    check(old||(cleared&&finalExists),'chat_archive_recovery_required','当前会话在归档期间发生变化，原记录及新记录均已保留。');
    const empty=readBytes(storage,emptyFile,2,{missing:true,code:'chat_archive_corrupt'});
    if(old){
      check(empty&&empty.equals(EMPTY),'chat_archive_recovery_required','清空临时文件损坏，当前记录未清除。');
      if(stageExists){
        // Complete and validate the archive before the first change to current.
        fs.renameSync(staged,final);
      }
      // Recovery may find a published directory from an interrupted rename
      // before its parent sync. Make it durable again before clearing current.
      syncDir(root);syncDir(pending);
      const published=archiveAt(storage,final,id,j.archiveId,true);checkTransaction(published.manifest,j);
      const latest=loadCurrent(storage,id);
      check(latest.exists&&latest.currentHash===j.contentHash&&latest.messageCount===j.messageCount,
        'chat_archive_recovery_required','当前会话在归档期间发生变化，已保留数据。');
      // Same-volume atomic file replacement. No deletion/truncation of current.
      fs.renameSync(emptyFile,latest.file);syncDir(latest.root);syncDir(pending);
      const after=loadCurrent(storage,id);
      check(after.exists&&after.currentHash===EMPTY_HASH&&after.messageCount===0,
        'chat_archive_recovery_required','新会话未完成验证，已保留归档。');
    }else{
      check(!stageExists&&empty===null,'chat_archive_recovery_required','会话清空状态与日志不一致，已保留数据。');
      syncDir(root);syncDir(current.root);syncDir(pending);
    }
    const done=path.join(root,'.done-'+j.transaction);
    check(!stat(storage,done),'chat_archive_recovery_required','会话恢复日志存在冲突。');
    fs.renameSync(pending,done);syncDir(root);removeResidue(done);
    return dto(existing.manifest);
  }catch(e){
    if(e.code==='chat_archive_recovery_required')throw e;
    fail('chat_archive_recovery_required','会话归档流程尚未完成，已保留现有数据，需先恢复。');
  }
}
function recoverChatArchive(storage,id){return recoveryTransaction(storage,projectId(id))!==null;}
function recoverAccountChatArchives(storage){
  const root=accountArchiveRoot(storage),result={recovered:[],blocked:[]};if(!root)return result;
  for(const id of entries(storage,root,MAX_PROJECTS)){
    check(PROJECT.test(id),'chat_archive_recovery_required','账号会话目录存在未知作品标识。');
    try{if(recoverChatArchive(storage,id))result.recovered.push(id);}
    catch(e){result.blocked.push({projectId:id,code:knownError(e)?e.code:'chat_archive_recovery_required',message:knownError(e)?e.message:'会话恢复未完成，已保留记录。'});}
  }
  return result;
}
function startNewChat(storage,id,options={}){
  check(exactKeys(options,['label','expectedCurrentHash'])&&isHash(options.expectedCurrentHash),'chat_archive_invalid','开始新会话必须先查看并确认当前会话。');
  const label=labelValue(options.label);
  noPending(storage,id);
  const current=loadCurrent(storage,id,true);
  check(current.currentHash===options.expectedCurrentHash,'chat_archive_conflict','当前会话在确认后发生变化，请重新预览。');
  if(!current.hasMessages)return {archive:null,currentHash:current.currentHash,messageCount:0};
  const history=listChatArchives(storage,id);
  check(history.length<MAX_ARCHIVES,'chat_archive_limit','本作品历史归档已达1024条上限；当前会话未清空，既有历史不会删除。');
  const root=archiveRoot(storage,id,true),transaction=random(),sessionId='chat-'+random();
  const build=path.join(root,'.build-'+transaction),pending=path.join(root,'.pending'),staged=path.join(build,'archive');
  safe(storage,build);fs.mkdirSync(build,{mode:0o700});
  const manifest={version:1,projectId:id,id:sessionId,label,createdAt:new Date().toISOString(),messageCount:current.messageCount,contentHash:current.currentHash,byteLength:current.bytes.length};
  const journal={version:1,projectId:id,archiveId:sessionId,transaction,contentHash:current.currentHash,messageCount:current.messageCount,byteLength:current.bytes.length};
  try{
    fs.mkdirSync(staged,{mode:0o700});
    durable(path.join(staged,'messages.json'),current.bytes);
    durable(path.join(staged,'manifest.json'),Buffer.from(JSON.stringify(manifest)));
    syncDir(staged);
    const verified=archiveAt(storage,staged,id,sessionId,true);checkTransaction(verified.manifest,journal);
    durable(path.join(build,'empty.json'),EMPTY);
    durable(path.join(build,'journal.json'),Buffer.from(JSON.stringify(journal)));syncDir(build);
    const latest=loadCurrent(storage,id);
    check(latest.exists&&latest.currentHash===current.currentHash&&latest.messageCount===current.messageCount,'chat_archive_conflict','当前会话在准备归档时发生变化，未清空。');
    check(!stat(storage,pending)&&!stat(storage,path.join(root,sessionId)),'chat_archive_conflict','会话归档标识冲突。');
    fs.renameSync(build,pending);syncDir(root);
    const archived=recoveryTransaction(storage,id);
    check(archived?.id===sessionId,'chat_archive_recovery_required','会话新建未完成确认。');
    return {archive:archived,currentHash:EMPTY_HASH,messageCount:0};
  }catch(e){
    removeResidue(build);
    if(hasPendingChatArchive(storage,id))fail('chat_archive_recovery_required','归档尚未完成，已保留当前或历史记录；请先恢复。');
    if(knownError(e))throw e;
    fail('chat_archive_unsafe','归档文件写入失败，未清除未经归档的会话，请检查本机磁盘。');
  }
}
function publicOperation(fn){
  return (...args)=>{try{return fn(...args);}catch(e){if(knownError(e))throw e;fail('chat_archive_unsafe','本机会话文件操作失败，请检查磁盘空间及权限。');}};
}
module.exports={CHAT_ARCHIVE_LIMITS,encodeCurrentMessages:publicOperation(encodeCurrentMessages),currentChatState:publicOperation(currentChatState),readCurrentChat:publicOperation(readCurrentChat),
  listChatArchives:publicOperation(listChatArchives),readChatArchive:publicOperation(readChatArchive),startNewChat:publicOperation(startNewChat),
  hasPendingChatArchive:publicOperation(hasPendingChatArchive),recoverChatArchive:publicOperation(recoverChatArchive),recoverAccountChatArchives:publicOperation(recoverAccountChatArchives)};
