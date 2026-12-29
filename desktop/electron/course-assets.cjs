// Purpose-bound private course resource transfer. The caller supplies only the
// metadata displayed by the authenticated course/meeting DTO, never a URL or
// local destination. Raw bytes are delivered only after exact integrity checks.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const MiB=1024*1024,MAX_VIDEO_PREVIEW=64*MiB;
const FORMATS=Object.freeze({
 png:{mime:'image/png',ext:['png'],max:8*MiB},jpeg:{mime:'image/jpeg',ext:['jpg','jpeg'],max:8*MiB},
 pdf:{mime:'application/pdf',ext:['pdf'],max:32*MiB},
 pptx:{mime:'application/vnd.openxmlformats-officedocument.presentationml.presentation',ext:['pptx'],max:32*MiB},
 mp4:{mime:'video/mp4',ext:['mp4'],max:100*MiB},
});
const HASH=/^[a-f0-9]{64}$/,REQUEST=/^[A-Za-z0-9_-]{16,128}$/,unsafe=/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u;
class AssetError extends Error{}
const fail=(code,message,status=400)=>Object.assign(new AssetError(message),{code,status});
const invalid=()=>fail('asset_request_invalid','课件操作参数无效，请刷新课程后重新选择。');
const changed=()=>fail('asset_binding_changed','课件内容或版本已变化，未读取或保存，请刷新课程后重新选择。',409);
const pos=v=>Number.isSafeInteger(v)&&v>0;
function exact(value,fields){return value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===fields.length&&fields.every(k=>Object.hasOwn(value,k));}
function normalizeProof(raw,preview){
 if(!exact(raw,['filename','format','mime','size_bytes','sha256'])||!Object.hasOwn(FORMATS,raw.format))throw invalid();
 const type=FORMATS[raw.format],name=raw.filename;
 if(typeof name!=='string'||!name.trim()||name!==name.trim()||Array.from(name).length>120||unsafe.test(name)||/[\\/:]/.test(name)||/^\./.test(name)||name.endsWith('.')||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)||
    !type.ext.includes(name.split('.').at(-1).toLowerCase())||raw.mime!==type.mime||!pos(raw.size_bytes)||raw.size_bytes>type.max||typeof raw.sha256!=='string'||!HASH.test(raw.sha256))throw invalid();
 if(preview&&(raw.format==='pptx'||raw.format==='mp4'&&raw.size_bytes>MAX_VIDEO_PREVIEW))throw fail('asset_preview_unavailable','该课件没有可用预览，请下载原件。',409);
 return {filename:name,format:raw.format,mime:type.mime,size_bytes:raw.size_bytes,sha256:raw.sha256};
}
function normalizeRequest(input,action){
 if(!['preview','download'].includes(action)||!exact(input,['assetId','meetingId','expectedEpoch','requestId','proof'])||!pos(input.assetId)||input.meetingId!==null&&!pos(input.meetingId)||
   !Number.isSafeInteger(input.expectedEpoch)||input.expectedEpoch<0||typeof input.requestId!=='string'||!REQUEST.test(input.requestId))throw invalid();
 const proof=normalizeProof(input.proof,action==='preview');
 const endpoint='/api/org/'+(input.meetingId===null?'':'meetings/'+input.meetingId+'/')+'assets/'+input.assetId+'/'+action;
 return {assetId:input.assetId,meetingId:input.meetingId,expectedEpoch:input.expectedEpoch,requestId:input.requestId,proof,endpoint};
}
function cancelRequest(input){if(!exact(input,['expectedEpoch','requestId'])||!Number.isSafeInteger(input.expectedEpoch)||input.expectedEpoch<0||typeof input.requestId!=='string'||!REQUEST.test(input.requestId))throw invalid();return input;}
function trustedOrigin(base){
 let u;try{u=new URL(base);}catch{throw fail('asset_https_required','私有课件仅能使用 HTTPS 服务，或本机开发连接。',403);}
 if(u.username||u.password||u.search||u.hash||u.pathname!=='/'||!(u.protocol==='https:'||u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname)))
  throw fail('asset_https_required','私有课件仅能使用 HTTPS 服务，或本机开发连接。',403);
 return u.origin;
}
function blockedCloudPath(endpoint){return /^\/api\/org\/(?:assets(?:\/|$)|asset-uploads(?:\/|$)|(?:lessons|meetings)\/[^/]+\/assets(?:\/|$))/.test(endpoint);}
async function discard(response){try{await response?.body?.cancel();}catch{}}
async function readError(response,guard){
 let reader;
 try{
  if(!response.body)return null;
  reader=response.body.getReader();let bytes=0;const chunks=[];
  for(;;){const next=await reader.read();guard();if(next.done)break;bytes+=next.value.byteLength;if(bytes>8192)return null;chunks.push(Buffer.from(next.value));}
  const p=JSON.parse(Buffer.concat(chunks,bytes).toString('utf8'));
  return typeof p?.error?.code==='string'&&/^[a-z][a-z0-9_]{0,63}$/.test(p.error.code)?p.error.code:null;
 }catch{return null;}
 finally{if(reader){try{await reader.cancel();}catch{};reader.releaseLock();}}
}
async function verifiedBytes(response,proof,guard){
 const length=response.headers.get('content-length'),mime=response.headers.get('content-type'),hash=response.headers.get('x-content-sha256'),encoding=response.headers.get('content-encoding');
 if(response.status!==200||length!==String(proof.size_bytes)||mime!==proof.mime||hash!==proof.sha256||(encoding!==null&&encoding!=='identity')||response.headers.has('content-range')||!response.body){await discard(response);throw changed();}
 const result=Buffer.allocUnsafe(proof.size_bytes),reader=response.body.getReader(),sha=crypto.createHash('sha256');let total=0,complete=false;
 try{
  for(;;){const part=await reader.read();guard();if(part.done){complete=true;break;}const value=part.value;
   if(!value||!Number.isSafeInteger(value.byteLength)||total+value.byteLength>result.length)throw changed();
   const chunk=Buffer.from(value);chunk.copy(result,total);sha.update(chunk);total+=chunk.length;
  }
  if(total!==proof.size_bytes||sha.digest('hex')!==proof.sha256)throw changed();
  return result;
 }catch(e){if(e instanceof AssetError)throw e;throw fail('asset_transfer_failed','课件传输未完成，未保存任何文件，请检查网络后重试。',503);}
 finally{if(!complete)try{await reader.cancel();}catch{};reader.releaseLock();}
}
function suggestedName(proof){return proof.filename.replace(/[<>"|?*]/g,'_');}
function saveTarget(target,proof,formats=FORMATS){
 if(typeof target!=='string'||!path.isAbsolute(target)||!formats[proof.format]?.ext.includes(path.extname(target).slice(1).toLowerCase()))
  throw fail('asset_save_path_invalid','请选择与课件格式一致的本地文件名。');
 // Refuse every existing directory entry, including links (including broken
 // links). Link publication below also prevents a race after this check.
 try{fs.lstatSync(target);throw fail('asset_destination_exists','选择的文件已存在，不会覆盖。请选择新文件名。',409);}
 catch(e){if(e.code!=='ENOENT')throw e instanceof AssetError?e:fail('asset_save_failed','无法选择该本地位置，请选择其他目录。',409);}
 return target;
}
function saveVerifiedBytes(target,proof,bytes,guard,formats=FORMATS){
 saveTarget(target,proof,formats);guard();
 const temp=path.join(path.dirname(target),'.course-resource-'+crypto.randomBytes(16).toString('hex')+'.part');
 let fd,owned=false,linked=false;
 try{
  fd=fs.openSync(temp,'wx',0o600);owned=true;fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
  guard();fs.linkSync(temp,target);linked=true;
  // Once published, failure to remove the temporary sibling must never be
  // reported as a successful save. Only our created file may be removed.
  fs.unlinkSync(temp);owned=false;
  return {saved:true};
 }catch(e){
  if(linked)try{const t=fs.lstatSync(target),s=fs.lstatSync(temp);if(t.dev===s.dev&&t.ino===s.ino)fs.unlinkSync(target);}catch{}
  if(e instanceof AssetError)throw e;
  if(e.code==='EEXIST')throw fail('asset_destination_exists','选择的文件已存在，不会覆盖。请选择新文件名。',409);
  throw fail('asset_save_failed','未能安全保存文件，请选择支持独占保存的本地目录。',409);
 }finally{if(fd!==undefined)try{fs.closeSync(fd);}catch{};if(owned)try{fs.unlinkSync(temp);}catch{}}
}
function failure(e){return e instanceof AssetError?{ok:false,status:e.status,error:{code:e.code,message:e.message}}:{ok:false,status:503,error:{code:'asset_transfer_failed',message:'课件操作未完成，请检查网络或联系管理员。'}};}
module.exports={FORMATS,AssetError,fail,failure,normalizeRequest,cancelRequest,trustedOrigin,blockedCloudPath,discard,readError,verifiedBytes,suggestedName,saveTarget,saveVerifiedBytes};
