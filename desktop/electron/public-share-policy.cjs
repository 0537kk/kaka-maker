// Public showcase ownership is checked against the authenticated live cloud
// object, not the editable local cloud status or a renderer-supplied work ID.
const positive=v=>Number.isSafeInteger(v)&&v>0;
const fail=(message,code='invalid_share_request',status=400)=>Object.assign(new Error(message),{code,status});
function assertOwnedWork(work,meta,user){
  if(!work||!meta||!user||!positive(meta.cloudWorkId)||work.id!==meta.cloudWorkId||
      work.project_id!==meta.id||Number(work.org_id)!==Number(user.org_id)||Number(work.user_id)!==Number(user.id)||
      work.can_edit!==true)throw fail('无法确认此云端作品属于当前账号和本机项目。','forbidden',403);
  const source=Object.hasOwn(meta,'classroom')?meta.classroom:null;
  if((Object.hasOwn(meta,'classroom')&&(!source||!positive(source.meetingId)||!positive(source.classId)||!positive(source.lessonId)))||
      (source?(work?.meeting_id!==source?.meetingId||work?.class_id!==source?.classId):work.meeting_id!=null))
    throw fail('无法确认云端作品的课堂来源。','forbidden',403);
  return work;
}
function assertPublishedRevision(work,expected){
  const p=work?.published_revision;
  if(work?.status!=='published'||!positive(p?.id)||!positive(p?.number)||!positive(expected)||expected!==p.id||(work.published_revision_id!==undefined&&work.published_revision_id!==p.id))
    throw fail('社区发布状态或版本已经变化，请重新查看并确认。','share_revision_changed',409);
  return {id:p.id,number:p.number};
}
const {inflateSync}=require('node:zlib');
const SHARE_PNG_PREFIX='data:image/png;base64,',MAX_SHARE_PNG=5*1024*1024;
const crcTable=Uint32Array.from({length:256},(_,n)=>{let c=n;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);return c>>>0;});
function crc32(buf){let c=0xffffffff;for(const b of buf)c=(c>>>8)^crcTable[(c^b)&255];return (c^0xffffffff)>>>0;}
// Electron canvas produces a single, 8-bit RGB(A) PNG. Do not accept
// arbitrary ancillary chunks, unknown compressed tails, paths, or URLs.
function validateShareScreenshot(uri){
  const invalid=()=>{throw fail('截图必须为本地重编码、无元数据的 PNG（最长边 2048，最大 5 MiB）。','invalid_share_screenshot');};
  if(typeof uri!=='string'||!uri.startsWith(SHARE_PNG_PREFIX)||uri.length>SHARE_PNG_PREFIX.length+Math.ceil(MAX_SHARE_PNG/3)*4)invalid();
  const raw=uri.slice(SHARE_PNG_PREFIX.length);
  if(!raw||raw.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(raw))invalid();
  const png=Buffer.from(raw,'base64');
  if(png.length<45||png.length>MAX_SHARE_PNG||png.toString('base64')!==raw||!png.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))invalid();
  let at=8,count=0,width,height,channels,ended=false,total=0;const blocks=[];
  while(at<png.length){
    if(++count>2048||at+12>png.length)invalid();
    const size=png.readUInt32BE(at),end=at+12+size,type=png.toString('ascii',at+4,at+8),data=png.subarray(at+8,end-4);
    if(end>png.length||crc32(png.subarray(at+4,end-4))!==png.readUInt32BE(end-4))invalid();
    if(count===1){
      if(type!=='IHDR'||size!==13)invalid();
      width=data.readUInt32BE(0);height=data.readUInt32BE(4);channels=({2:3,6:4})[data[9]];
      if(!width||!height||width>2048||height>2048||!channels||data[8]!==8||data[10]!==0||data[11]!==0||data[12]!==0)invalid();
    }else if(type==='IDAT'){blocks.push(data);total+=size;}
    else if(type==='IEND'&&size===0&&total>0&&end===png.length){ended=true;break;}
    else invalid();
    at=end;
  }
  if(!ended)invalid();
  const stride=width*channels+1,expected=stride*height;
  try{
    const inflated=inflateSync(Buffer.concat(blocks,total),{maxOutputLength:expected,info:true});
    if(inflated.buffer.length!==expected||inflated.engine.bytesWritten!==total)invalid();
    for(let p=0;p<expected;p+=stride)if(inflated.buffer[p]>4)invalid();
  }catch{invalid();}
  return uri;
}
const ROOT='/api/org/public-shares',CAP='public_share.manage';
const CONFIRMATIONS=['confirm_public_content','confirm_authorized_content','confirm_image_rights','confirm_copyright'];
const STATUSES=new Set(['pending','approved','rejected','revoked']),LINK_STATES=new Set(['not_issued','active','expired','unavailable']);
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const keys=(v,allowed)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>allowed.includes(k));
const invalidDto=()=>{throw fail('服务器未返回可核对的公开分享状态，请刷新。','invalid_share_response',502);};
function boundedText(v,max,{required=false}={}){
  if(typeof v!=='string'||v.length>max||required&&!v.trim()||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v))throw fail('展示文字不符合长度或格式要求。');
  return v.trim();
}
function prepareShareRequest(input,work){
  if(!keys(input,['revision_id','title','description','image_data_uri','confirm_image_from_work',...CONFIRMATIONS]))throw fail('申请不得包含账号、路径、文件列表或其他额外字段。');
  const revision=assertPublishedRevision(work,input.revision_id);
  if(!CONFIRMATIONS.every(c=>input[c]===true))throw fail('申请公开分享前，请逐项明确确认公开内容、适用内容授权、肖像和版权。','confirmation_required');
  const clean={work_id:work.id,revision_id:revision.id,title:boundedText(input.title,80,{required:true}),description:boundedText(input.description??'',400)};
  for(const c of CONFIRMATIONS)clean[c]=true;
  if(input.image_data_uri!==undefined){
    if(input.confirm_image_from_work!==true)throw fail('请明确确认截图来自本次申请展示的作品。','confirmation_required');
    clean.image_data_uri=validateShareScreenshot(input.image_data_uri);clean.confirm_image_from_work=true;
  }else if(Object.hasOwn(input,'confirm_image_from_work'))throw fail('未选截图，无需确认截图来源。');
  return clean;
}
function normalizeShareDto(data,workId,expectedId,user){
  if(user&&(Number(data?.owner_id)!==Number(user.id)||Number(data?.org_id)!==Number(user.org_id)))invalidDto();
  if(!data||!positive(data.id)||data.work_id!==workId||(expectedId!==undefined&&data.id!==expectedId)||!positive(data.revision_id)||!positive(data.revision_number)||
     !positive(data.revision)||!hex(data.snapshot_hash)||!STATUSES.has(data.status)||!LINK_STATES.has(data.link_state)||typeof data.has_image!=='boolean'||
     (data.has_image?!hex(data.image_hash):data.image_hash!=null)||
     typeof data.title!=='string'||!data.title.trim()||data.title.length>80||typeof data.description!=='string'||data.description.length>400||
     !['can_issue','can_revoke'].every(k=>typeof data[k]==='boolean'))invalidDto();
  const date=v=>typeof v==='string'&&v.length<=48&&Number.isFinite(Date.parse(v))?v:null;
  if(data.link_state==='active'&&!date(data.expires_at))invalidDto();
  const reason=v=>typeof v==='string'?v.slice(0,1000):'';
  const confirmations={};for(const c of [...CONFIRMATIONS,'confirm_image_from_work'])confirmations[c]=data.confirmations?.[c.replace(/^confirm_/,'')]===true;
  // Deliberate allowlist. No raw link, digest, user identity, storage path,
  // source snapshot contents or arbitrary URL are forwarded on normal reads.
  return {id:data.id,work_id:workId,revision_id:data.revision_id,revision_number:data.revision_number,snapshot_hash:data.snapshot_hash,
    title:data.title,description:data.description,has_image:data.has_image,image_hash:data.has_image?data.image_hash:null,status:data.status,revision:data.revision,
    requested_at:date(data.requested_at),reviewed_at:date(data.reviewed_at),review_reason:reason(data.review_reason),revoked_at:date(data.revoked_at),
    revocation_reason:reason(data.revocation_reason),expires_at:date(data.expires_at),link_state:data.link_state,
    can_issue:data.can_issue,can_revoke:data.can_revoke,confirmations};
}
function prepareShareIssue(input,share,work){
  if(!keys(input,['days','revision','confirm_public_share','rotate_existing','expected_snapshot_hash','expected_image_hash'])||
     input.confirm_public_share!==true||!positive(input.days)||input.days>30||!positive(input.revision)||typeof input.rotate_existing!=='boolean')
    throw fail('请确认生成链接、有效天数和是否轮换旧链接。','confirmation_required');
  assertPublishedRevision(work,share?.revision_id);
  if(share?.status!=='approved'||share.can_issue!==true||share.revision!==input.revision||
     share.snapshot_hash!==input.expected_snapshot_hash||share.image_hash!==input.expected_image_hash)
    throw fail('审核状态或展示内容已变化，请刷新并重新确认。','share_state_changed',409);
  if((share.link_state==='active')!==input.rotate_existing)throw fail('旧链接状态已变化，请刷新后明确确认是否轮换。','share_state_changed',409);
  return {days:input.days,revision:share.revision,confirm_public_share:true,rotate_existing:input.rotate_existing};
}
function safePublicShareUrl(apiBase,publicPath){
  if(typeof publicPath!=='string'||!/^\/share\/[A-Za-z0-9_-]{43}$/.test(publicPath))throw fail('服务器未返回本服务的有效分享路径。','invalid_share_path',502);
  const base=new URL(apiBase);
  if(!['http:','https:'].includes(base.protocol)||base.username||base.password||base.search||base.hash)throw fail('当前服务地址不支持生成可信公开链接。','invalid_share_path',502);
  return base.href.replace(/\/+$/,'')+publicPath;
}
module.exports={ROOT,CAP,MAX_SHARE_PNG,SHARE_PNG_PREFIX,assertOwnedWork,assertPublishedRevision,validateShareScreenshot,prepareShareRequest,normalizeShareDto,prepareShareIssue,safePublicShareUrl};
