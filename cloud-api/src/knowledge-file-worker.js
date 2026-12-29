// Dedicated bounded worker: only parses provided bytes; no render, OCR,
// script/action execution, original file paths, arbitrary URL or fetch.
import {parentPort,workerData} from 'node:worker_threads';
import {createRequire} from 'node:module';
import path from 'node:path';
import yauzl from 'yauzl';
import {SaxesParser} from 'saxes';
globalThis.fetch=async()=>{throw Error('document worker network disabled');};
const LIMIT=50000,ZIP_TOTAL=48*1024*1024,XML_MAX=4*1024*1024,ZIP_FILES=1024;
const failure=(code='knowledge_file_invalid')=>Object.assign(Error(code),{code});
const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WS='http://purl.oclc.org/ooxml/wordprocessingml/main';
const word=(tag,name)=>(tag.uri===W||tag.uri===WS)&&tag.local===name;
const checkedText=s=>{const clean=s.replace(/\r\n?/g,'\n').trim();if(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(clean))throw failure();return clean;};
function join(units,unit,totalUnits){
 let content='',segments=[];for(const {index,text} of units){
  const s=checkedText(text);if(!s)continue;
  if(content)content+='\n\n';const start=content.length;content+=s;if(content.length>LIMIT||segments.length>=5000)throw failure('knowledge_text_limit');
  segments.push({unit,index,start,end:content.length});
 }
 if(!content)throw failure(unit==='page'?'knowledge_pdf_no_text':'knowledge_no_text');
 return {content,segments,total_units:totalUnits,empty_units:totalUnits-segments.length};
}
function xml(bytes,handler){
 let src;try{src=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw failure();}
 if(/<!DOCTYPE|<!ENTITY/i.test(src))throw failure();
 const p=new SaxesParser({xmlns:true,fragment:false});let depth=0,nodes=0;
 p.on('doctype',()=>{throw failure();});
 p.on('error',()=>{throw failure();});
 p.on('opentag',tag=>{if(++depth>128||++nodes>200000)throw failure();handler?.open?.(tag,depth);});
 p.on('closetag',tag=>{handler?.close?.(tag,depth);depth--;});
 p.on('text',text=>handler?.text?.(text));p.on('cdata',text=>handler?.text?.(text));
 p.write(src).close();if(depth!==0)throw failure();
}
const crcTable=Uint32Array.from({length:256},(_,x)=>{for(let i=0;i<8;i++)x=(x>>>1)^((x&1)?0xedb88320:0);return x>>>0;});
const crc32=b=>{let c=0xffffffff;for(const n of b)c=(c>>>8)^crcTable[(c^n)&255];return (c^0xffffffff)>>>0;};
async function docx(bytes){
 const zip=await yauzl.fromBufferPromise(bytes,{strictFileNames:true,validateEntrySizes:true});let main=null,types=false,rootLink=false,total=0,count=0;
 const names=new Set();
 try{
  for await(const entry of zip.eachEntry()){
   const n=entry.fileName,parts=(n.endsWith('/')?n.slice(0,-1):n).split('/');
   if(++count>ZIP_FILES||!n||n.length>240||n.startsWith('/')||/[\\:%\u0000-\u001f\u007f]/.test(n)||parts.some(x=>!x||x==='.'||x==='..')||names.has(n.toLowerCase())||
      (entry.generalPurposeBitFlag&1)||![0,8].includes(entry.compressionMethod)||
      ((entry.externalFileAttributes>>>16)&0xf000)===0xa000||
      /(?:^|\/)(?:vbaProject[^/]*|activeX|embeddings)(?:\/|$)/i.test(n)||/\.(?:bin|exe|dll|js|vbs|hta|docm|dotm)$/i.test(n))throw failure();
   names.add(n.toLowerCase());total+=entry.uncompressedSize;if(total>ZIP_TOTAL||entry.uncompressedSize>ZIP_TOTAL||entry.uncompressedSize>Math.max(1024*1024,entry.compressedSize*300))throw failure('knowledge_file_limit');
   if(n!=='word/document.xml'&&n!=='[Content_Types].xml'&&!n.endsWith('.rels'))continue;
   if(entry.uncompressedSize>XML_MAX)throw failure('knowledge_file_limit');
   const stream=await zip.openReadStreamPromise(entry);const chunks=[];let size=0;
   for await(const part of stream){size+=part.length;if(size>XML_MAX||size>entry.uncompressedSize)throw failure();chunks.push(part);}
   const data=Buffer.concat(chunks);if(data.length!==entry.uncompressedSize||crc32(data)!==entry.crc32)throw failure();
   if(n==='word/document.xml'){main=data;continue;}
   xml(data,{open(tag){
    if(n==='[Content_Types].xml'&&tag.local==='Override'){
     const a=Object.values(tag.attributes),part=a.find(x=>x.local==='PartName')?.value,content=a.find(x=>x.local==='ContentType')?.value;
     if(/macroEnabled|vbaProject|activeX/i.test(content||''))throw failure();
     if(part==='/word/document.xml'&&content==='application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml')types=true;
    }
    if(n.endsWith('.rels')&&tag.local==='Relationship'){
     const attr=Object.values(tag.attributes),target=attr.find(x=>x.local==='Target')?.value,mode=attr.find(x=>x.local==='TargetMode')?.value,type=attr.find(x=>x.local==='Type')?.value;
     if(mode?.toLowerCase()==='external'||typeof target!=='string'||/^(?:[a-z][a-z0-9+.-]*:|\/\/|\\\\)/i.test(target))throw failure();
     if(n==='_rels/.rels'&&/(?:^|\/)officeDocument$/.test(type||'')&&['word/document.xml','/word/document.xml'].includes(target))rootLink=true;
    }
   }});
  }
 }finally{zip.close();}
 if(!main||!types||!rootLink)throw failure();
 let index=0,totalChars=0,current=null,body=false,doc=false,hiddenDepth=0,textDepth=0;const units=[];
 xml(main,{open(tag,depth){
  if(depth===1){if(!word(tag,'document'))throw failure();doc=true;}
  if(word(tag,'body'))body=true;if(!body)return;
  if(word(tag,'del')||word(tag,'moveFrom'))hiddenDepth++;
  if(word(tag,'p')){if(current!==null)throw failure();if(++index>5000)throw failure('knowledge_text_limit');current='';}
  if(current===null||hiddenDepth)return;
  if(word(tag,'t'))textDepth++;
  if(word(tag,'tab'))current+='\t';if(word(tag,'br')||word(tag,'cr'))current+='\n';
 },text(t){if(current!==null&&textDepth>0&&!hiddenDepth){totalChars+=t.length;if(totalChars>LIMIT)throw failure('knowledge_text_limit');current+=t;}},
 close(tag){if(word(tag,'t')&&textDepth>0&&!hiddenDepth)textDepth--;if(word(tag,'p')&&current!==null){units.push({index,text:current});current=null;textDepth=0;}if((word(tag,'del')||word(tag,'moveFrom'))&&hiddenDepth)hiddenDepth--;if(word(tag,'body'))body=false;}});
 if(!doc)return;return join(units,'paragraph',index);
}
async function pdf(bytes){
 if(!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(bytes.subarray(0,16).toString('latin1'))||!(/%%EOF\s*$/.test(bytes.subarray(-4096).toString('latin1'))))throw failure();
 const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
 const require=createRequire(import.meta.url),packageRoot=path.dirname(require.resolve('pdfjs-dist/package.json'));
 const local=part=>path.join(packageRoot,part)+path.sep;
 const loading=getDocument({data:new Uint8Array(bytes),isEvalSupported:false,enableXfa:false,useSystemFonts:false,disableFontFace:true,useWorkerFetch:false,
   cMapUrl:local('cmaps'),cMapPacked:true,standardFontDataUrl:local('standard_fonts'),wasmUrl:local('wasm'),disableAutoFetch:true,disableStream:true,disableRange:true,
   stopAtErrors:true,maxImageSize:16000000,verbosity:0});
 try{
  const document=await loading.promise;if(!Number.isSafeInteger(document.numPages)||document.numPages<1||document.numPages>64)throw failure('knowledge_file_limit');
  let combined=0;const units=[];
  for(let i=1;i<=document.numPages;i++){
   const page=await document.getPage(i),text=await page.getTextContent();let value='';
   for(const item of text.items){
    if(typeof item.str!=='string')continue;combined+=item.str.length+1;if(combined>LIMIT)throw failure('knowledge_text_limit');
    value+=item.str+(item.hasEOL?'\n':' ');
   }
   units.push({index:i,text:value});page.cleanup();
  }
  return join(units,'page',document.numPages);
 }finally{await loading.destroy();}
}
try{
 const bytes=Buffer.from(workerData.bytes),value=workerData.format==='docx'?await docx(bytes):await pdf(bytes);
 // No raw diagnostics, PDF content or parser stderr in parent logs.
 parentPort.postMessage({ok:true,value});
}catch(e){parentPort.postMessage({ok:false,code:typeof e?.code==='string'&&e.code.startsWith('knowledge_')?e.code:'knowledge_file_invalid'});}
