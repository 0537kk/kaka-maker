// Reject malformed managed-file DTOs rather than presenting guessed paths or
// previews. Native IPC and backend independently enforce the same limits.
const MiB=1024*1024;
const TYPES={png:{mime:'image/png',ext:['png'],limit:8*MiB},jpeg:{mime:'image/jpeg',ext:['jpg','jpeg'],limit:8*MiB},pdf:{mime:'application/pdf',ext:['pdf'],limit:32*MiB},pptx:{mime:'application/vnd.openxmlformats-officedocument.presentationml.presentation',ext:['pptx'],limit:32*MiB},mp4:{mime:'video/mp4',ext:['mp4'],limit:100*MiB}};
const positive=v=>Number.isSafeInteger(v)&&v>0;
const plain=/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\\/:]/u;
export function courseFileProof(raw){
 if(!raw||!Object.hasOwn(TYPES,raw.format))return null;
 const type=TYPES[raw.format],name=raw.filename;
 if(typeof name!=='string'||!name.trim()||name!==name.trim()||Array.from(name).length>120||plain.test(name)||name.startsWith('.')||name.endsWith('.')||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)||
  !type.ext.includes(name.split('.').at(-1).toLowerCase())||raw.mime!==type.mime||!positive(raw.size_bytes)||raw.size_bytes>type.limit||typeof raw.sha256!=='string'||!/^[a-f0-9]{64}$/.test(raw.sha256))return null;
 return {filename:name,format:raw.format,mime:type.mime,size_bytes:raw.size_bytes,sha256:raw.sha256};
}
export function normalizeCourseAttachment(raw){
 const original=courseFileProof(raw);
 if(!original||raw.download_available!==true||typeof raw.preview_available!=='boolean'||typeof raw.allow_cross_org_copy!=='boolean')return null;
 let preview=null;
 if(raw.preview_available){
  const p=courseFileProof(raw.preview),source=raw.preview?.source;
  if(!p||p.format==='pptx'||p.format==='mp4'&&p.size_bytes>64*MiB)return null;
  if(source==='original'){
   if(original.format==='pptx'||JSON.stringify(p)!==JSON.stringify(original))return null;
  }else if(source!=='author_provided'||original.format!=='pptx'||!['png','jpeg','pdf'].includes(p.format))return null;
  preview={...p,source};
 }else if(raw.preview!==null)return null;
 return {...original,allow_cross_org_copy:raw.allow_cross_org_copy,download_available:true,preview_available:Boolean(preview),preview};
}
export function courseFileFlags(asset){
 const attachment=normalizeCourseAttachment(asset?.attachment);
 return {attachment,managed_unavailable:asset?.managed_unavailable===true||asset?.attachment!=null&&!attachment,legacy_path_present:asset?.legacy_path_present===true||typeof asset?.file_path==='string'&&Boolean(asset.file_path.trim())};
}
export function hasCourseFile(asset){const flags=courseFileFlags(asset);return Boolean(flags.attachment||flags.managed_unavailable||flags.legacy_path_present);}
export function canUseCourseFile(session,meetingId){
 const top=Array.isArray(session?.capabilities)?session.capabilities:null,nested=Array.isArray(session?.user?.capabilities)?session.user.capabilities:null;
 const caps=new Set(top&&nested?top.filter(c=>nested.includes(c)):top||nested||[]),u=session?.user,o=session?.org;
 if(!Number.isSafeInteger(session?.epoch)||session.epoch<0||!['org_admin','teacher','student'].includes(u?.role)||u.status!=='active'||o?.status!=='active'||!positive(Number(u.id))||!positive(Number(o.id))||Number(u.org_id)!==Number(o.id))return false;
 return meetingId===null?caps.has('course.read')&&(!caps.has('meeting.read')||caps.has('class.read')):positive(meetingId)&&caps.has('meeting.read');
}
export function courseAssetIdentity(asset,session,meetingId){
 return JSON.stringify([asset?.id,session?.epoch,session?.user?.id,session?.org?.id,meetingId,canUseCourseFile(session,meetingId),courseFileFlags(asset)]);
}
