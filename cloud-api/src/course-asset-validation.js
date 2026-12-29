// Only bounded, explicitly allowed document/media containers. Never extract
// archives into storage, execute Office content, or claim malware scanning.
import fs from 'node:fs';
import zlib from 'node:zlib';
import {HttpError} from './crud.js';
const MiB=1024*1024;
export const COURSE_ASSET_FORMATS=Object.freeze({pptx:{mime:'application/vnd.openxmlformats-officedocument.presentationml.presentation',extensions:['pptx'],max:32*MiB},pdf:{mime:'application/pdf',extensions:['pdf'],max:32*MiB},mp4:{mime:'video/mp4',extensions:['mp4'],max:100*MiB},png:{mime:'image/png',extensions:['png'],max:8*MiB},jpeg:{mime:'image/jpeg',extensions:['jpg','jpeg'],max:8*MiB}});
export const MAX_COURSE_ASSET_BYTES=100*MiB,MAX_VIDEO_PREVIEW=64*MiB;
const unsafeText=/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u;
const formatError=()=>new HttpError(400,'文件内容不是有效的受支持课件或媒体容器','asset_format_invalid');
export function plainAssetText(value,max,required=true){
 if(typeof value!=='string'||unsafeText.test(value)||Array.from(value).length>max||Buffer.byteLength(value,'utf8')>max*4||required&&!value.trim())throw new HttpError(400,'课件标题或文件名无效','asset_upload_invalid');
 return value.trim();
}
export function validateAssetFileName(filename,format){
 if(!Object.hasOwn(COURSE_ASSET_FORMATS,format))throw formatError();
 const name=plainAssetText(filename,120);
 if(name!==filename||/[\\/:]/.test(name)||name==='.'||name==='..'||name.endsWith('.')||/^\./.test(name)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))throw formatError();
 const ext=name.split('.').at(-1)?.toLowerCase();
 if(!COURSE_ASSET_FORMATS[format].extensions.includes(ext))throw formatError();return name;
}
export function validateAssetSize(size,format){
 if(!Object.hasOwn(COURSE_ASSET_FORMATS,format))throw formatError();
 if(!Number.isSafeInteger(size)||size<1)throw new HttpError(400,'课件大小必须为正整数','asset_upload_invalid');
 if(size>COURSE_ASSET_FORMATS[format].max)throw new HttpError(413,'课件超过该格式的上传大小限制','asset_too_large');
 return size;
}
const invalid=()=>{throw formatError();};
const crcTable=Uint32Array.from({length:256},(_,n)=>{for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0);return n>>>0;});
function crc32(buf){let c=0xffffffff;for(const b of buf)c=(c>>>8)^crcTable[(c^b)&255];return (c^0xffffffff)>>>0;}
function requirePdf(buf){
 if(buf.length<25||!/^%PDF-(?:1\.[0-7]|2\.0)(?:\r\n|\r|\n)/.test(buf.subarray(0,16).toString('latin1')))invalid();
 const tail=buf.subarray(Math.max(0,buf.length-4096)).toString('latin1');
 const x=/(?:\r\n|\r|\n)startxref\s*([0-9]+)\s+%%EOF[ \t\r\n\f]{0,1024}$/.exec(tail);
 if(!x)invalid();const off=Number(x[1]);if(!Number.isSafeInteger(off)||off<8||off>=buf.length||!/^(xref(?:\s|$)|[0-9]+\s+[0-9]+\s+obj\b)/.test(buf.subarray(off,off+64).toString('latin1')))invalid();
 // PDF preview is an explicitly opened native/browser document, not a
 // guarantee that a complex PDF has no scripts, embedded data or links.
}
function requirePng(buf){
 if(buf.length<45||!buf.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))invalid();
 let i=8,w,h,depth,color,idat=[],ended=false,header=false,palette=false,closedIdat=false;
 while(i<buf.length){if(i+12>buf.length)invalid();const n=buf.readUInt32BE(i),type=buf.toString('ascii',i+4,i+8),end=i+12+n;if(end>buf.length||!(/^[A-Za-z]{4}$/.test(type))||crc32(buf.subarray(i+4,i+8+n))!==buf.readUInt32BE(i+8+n))invalid();
 const p=buf.subarray(i+8,i+8+n);
 if(!header&&type!=='IHDR')invalid();
 if(type==='IHDR'){if(header||n!==13)invalid();w=p.readUInt32BE(0);h=p.readUInt32BE(4);depth=p[8];color=p[9];if(!w||!h||w>8192||h>8192||w*h>16000000||!([0,2,3,4,6].includes(color))||!([1,2,4,8,16].includes(depth))||(color===2||color===4||color===6)&&depth<8||color===3&&depth===16||p[10]!==0||p[11]!==0||p[12]!==0)invalid();header=true;}
 else if(type==='PLTE'){if(palette||idat.length||n<3||n>768||n%3)invalid();palette=true;}
 else if(type==='IDAT'){if(closedIdat||color===3&&!palette)invalid();idat.push(p);}
 else if(type==='IEND'){if(n||!idat.length||end!==buf.length)invalid();ended=true;break;}
 else {if(['acTL','fcTL','fdAT'].includes(type)||/^[A-Z]/.test(type))invalid();if(idat.length)closedIdat=true;}
 i=end;
 }
 if(!ended)invalid();
 const channels=({0:1,2:3,3:1,4:2,6:4})[color],stride=Math.ceil(w*channels*depth/8)+1,total=stride*h;if(total>128*MiB)invalid();
 let raw;try{raw=zlib.inflateSync(Buffer.concat(idat),{maxOutputLength:total});}catch{invalid();}
 if(raw.length!==total)invalid();for(let n=0;n<raw.length;n+=stride)if(raw[n]>4)invalid();
}
function requireJpeg(b){
 if(b.length<24||b[0]!==255||b[1]!==216)invalid();
 let i=2,sof=false,sos=false,ended=false,scanning=false;
 while(i<b.length){
  if(scanning){while(i<b.length&&b[i]!==255)i++;if(i>=b.length)invalid();while(i+1<b.length&&b[i+1]===255)i++;if(i+1>=b.length)invalid();const x=b[i+1];if(x===0||x>=208&&x<=215){i+=2;continue;}scanning=false;}
  if(b[i++]!==255)invalid();while(i<b.length&&b[i]===255)i++;if(i>=b.length)invalid();const marker=b[i++];
  if(marker===217){ended=true;break;}if(marker===216||marker===0||marker>=208&&marker<=215||marker===1)invalid();
  if(i+2>b.length)invalid();const n=b.readUInt16BE(i),end=i+n;if(n<2||end>b.length)invalid();
  if([192,193,194].includes(marker)){if(n<8||sof)invalid();const h=b.readUInt16BE(i+3),w=b.readUInt16BE(i+5),components=b[i+7];if(!w||!h||w>8192||h>8192||w*h>16000000||![1,3,4].includes(components)||n!==8+3*components)invalid();sof=true;}
  if(marker===218){if(!sof||n<6)invalid();sos=true;scanning=true;}
  i=end;
 }
 if(!ended||!sof||!sos||i!==b.length)invalid();
}
const xmlDecode=b=>{let s;try{s=new TextDecoder('utf-8',{fatal:true}).decode(b);}catch{invalid();}if(/<!DOCTYPE|<!ENTITY/i.test(s))invalid();return s;};
function requirePptx(b){
 const min=Math.max(0,b.length-65557);let e=-1;
 for(let i=b.length-22;i>=min;i--){if(b.readUInt32LE(i)===0x06054b50&&i+22+b.readUInt16LE(i+20)===b.length){e=i;break;}}
 if(e<0||b.readUInt16LE(e+4)||b.readUInt16LE(e+6)||b.readUInt16LE(e+8)!==b.readUInt16LE(e+10))invalid();
 const count=b.readUInt16LE(e+10),cdSize=b.readUInt32LE(e+12),cd=b.readUInt32LE(e+16);
 if(!count||count>4096||cd+cdSize!==e||cd>=e)invalid();
 const names=new Set(),ranges=[],required=new Map();let i=cd,total=0,slides=0;
 for(let k=0;k<count;k++){
  if(i+46>e||b.readUInt32LE(i)!==0x02014b50)invalid();
  const flag=b.readUInt16LE(i+8),method=b.readUInt16LE(i+10),crc=b.readUInt32LE(i+16),packed=b.readUInt32LE(i+20),size=b.readUInt32LE(i+24),nl=b.readUInt16LE(i+28),xl=b.readUInt16LE(i+30),cl=b.readUInt16LE(i+32),disk=b.readUInt16LE(i+34),ext=b.readUInt32LE(i+38),off=b.readUInt32LE(i+42),after=i+46+nl+xl+cl;
  if(!nl||after>e||disk||flag&~(0x800|0x8|0x6)||![0,8].includes(method)||size>64*MiB||total+size>256*MiB||((ext>>>16)&0xf000)===0xa000)invalid();
  const rawName=b.subarray(i+46,i+46+nl);let name;try{name=new TextDecoder('utf-8',{fatal:true}).decode(rawName);}catch{invalid();}
  const dir=name.endsWith('/'),segments=(dir?name.slice(0,-1):name).split('/');
  if(!name||name.startsWith('/')||/[\\:%\u0000-\u001f\u007f]/.test(name)||segments.some(x=>!x||x==='.'||x==='..')||names.has(name.toLowerCase())||/\b(?:vbaProject|activeX|embeddings)\b/i.test(name)||/\.(?:bin|exe|dll|js|vbs|hta|pptm)$/i.test(name))invalid();
  names.add(name.toLowerCase());
  if(off+30>cd||b.readUInt32LE(off)!==0x04034b50||b.readUInt16LE(off+6)!==flag||b.readUInt16LE(off+8)!==method)invalid();
  const ln=b.readUInt16LE(off+26),lx=b.readUInt16LE(off+28),start=off+30+ln+lx,finish=start+packed;
  if(ln!==nl||!b.subarray(off+30,off+30+ln).equals(rawName)||finish>cd)invalid();
  let last=finish;
  if(flag&8){if(last+12>cd)invalid();if(b.readUInt32LE(last)===0x08074b50)last+=4;if(last+12>cd||b.readUInt32LE(last)!==crc||b.readUInt32LE(last+4)!==packed||b.readUInt32LE(last+8)!==size)invalid();last+=12;}
  else if(b.readUInt32LE(off+14)!==crc||b.readUInt32LE(off+18)!==packed||b.readUInt32LE(off+22)!==size)invalid();
  ranges.push([off,last]);total+=size;
  if(dir&&(packed||size))invalid();
  let content;try{content=method===0?b.subarray(start,finish):zlib.inflateRawSync(b.subarray(start,finish),{maxOutputLength:Math.max(1,size)});}catch{invalid();}
  if(content.length!==size||crc32(content)!==crc)invalid();
  if(['[Content_Types].xml','_rels/.rels','ppt/presentation.xml'].includes(name))required.set(name,xmlDecode(content));
  if(/^ppt\/slides\/slide[1-9][0-9]*\.xml$/.test(name)){slides++;xmlDecode(content);}
  if(name.endsWith('.rels')){const x=xmlDecode(content);if(/TargetMode\s*=\s*['"]\s*External\s*['"]/i.test(x)||/Target\s*=\s*['"]\s*(?:[a-z][a-z0-9+.-]*:|\/\/|\\\\)/i.test(x))invalid();}
  i=after;
 }
 if(i!==e||!slides||required.size!==3||!required.get('[Content_Types].xml').includes('application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml')||/macroEnabled|vbaProject|activeX/i.test(required.get('[Content_Types].xml'))||!/<(?:[A-Za-z0-9_-]+:)?presentation\b/.test(required.get('ppt/presentation.xml')))invalid();
 ranges.sort((a,b)=>a[0]-b[0]);let at=0;for(const [a,z] of ranges){if(a!==at)invalid();at=z;}if(at!==cd)invalid();
}
function readExact(fd,at,n){const b=Buffer.alloc(n);let o=0;while(o<n){const got=fs.readSync(fd,b,o,n-o,at+o);if(!got)invalid();o+=got;}return b;}
function boxes(size,get,start=0,end=size){
 const out=[];let i=start;while(i<end){if(i+8>end||out.length>10000)invalid();const h=get(i,8),type=h.toString('ascii',4,8);let n=h.readUInt32BE(0),head=8;
 if(n===1){if(i+16>end)invalid();const big=get(i+8,8).readBigUInt64BE();if(big>BigInt(Number.MAX_SAFE_INTEGER))invalid();n=Number(big);head=16;}
 else if(n===0)n=end-i;
 if(n<head||i+n>end||!/^[\x20-\x7e]{4}$/.test(type))invalid();out.push({type,body:i+head,end:i+n,bytes:n-head});i+=n;}return out;
}
function mp4(fd,size){
 const get=(at,n)=>readExact(fd,at,n),top=boxes(size,get);
 const ftyp=top[0],moovs=top.filter(x=>x.type==='moov'),mdat=top.filter(x=>x.type==='mdat'&&x.bytes>0);
 if(ftyp?.type!=='ftyp'||ftyp.bytes<8||ftyp.bytes>1024||moovs.length!==1||!mdat.length||moovs[0].bytes>16*MiB)invalid();
 const brand=get(ftyp.body,4).toString('ascii');if(!/^(?:isom|iso[2-9]|mp4[12]|avc1|M4V |dash)$/.test(brand))invalid();
 let video=false;
 for(const trak of boxes(size,get,moovs[0].body,moovs[0].end).filter(x=>x.type==='trak'))
 for(const mdia of boxes(size,get,trak.body,trak.end).filter(x=>x.type==='mdia'))
 for(const h of boxes(size,get,mdia.body,mdia.end).filter(x=>x.type==='hdlr'&&x.bytes>=12))if(get(h.body+8,4).toString('ascii')==='vide')video=true;
 if(!video)invalid();
}
export function validateCourseAsset(fd,format,size){
 validateAssetSize(size,format);
 try{
  if(format==='mp4')mp4(fd,size);
  else{const b=readExact(fd,0,size);if(format==='pdf')requirePdf(b);else if(format==='png')requirePng(b);else if(format==='jpeg')requireJpeg(b);else requirePptx(b);}
 }catch(e){if(e instanceof HttpError)throw e;throw formatError();}
 return COURSE_ASSET_FORMATS[format].mime;
}
