import {Worker} from 'node:worker_threads';
import {createHash,randomBytes} from 'node:crypto';
import {HttpError} from './crud.js';
export const MAX_KNOWLEDGE_FILE_BYTES=8*1024*1024;
const LIMIT=50000;
const errors={
 knowledge_file_invalid:'无法解析有效的文件正文。加密、损坏、含外部关系/宏或不受支持的文档不会导入。',
 knowledge_file_limit:'文件或文档结构超过解析限制（8 MiB、64页PDF或有限DOCX结构）。',
 knowledge_text_limit:'提取正文超过50000字或段落限制，请拆分文件。',
 knowledge_pdf_no_text:'PDF没有可提取的文字层；不支持扫描件OCR，请先在本机OCR或另存文字版。',
 knowledge_no_text:'文件中没有可提取的正文。',
 knowledge_import_busy:'文件解析忙，请稍后重试。'
};
const fail=(code='knowledge_file_invalid')=>new HttpError(code==='knowledge_import_busy'?429:400,errors[code]||errors.knowledge_file_invalid,code);
const hash=v=>createHash('sha256').update(v).digest('hex');
let active=0;
export function decodeKnowledgeFile(v,format){
 if(!['txt','docx','pdf'].includes(format)||typeof v!=='string'||!v.length||v.length>Math.ceil(MAX_KNOWLEDGE_FILE_BYTES/3)*4||v.length%4||!(/^[A-Za-z0-9+/]+={0,2}$/).test(v))throw fail();
 const b=Buffer.from(v,'base64');if(!b.length||b.length>MAX_KNOWLEDGE_FILE_BYTES||b.toString('base64')!==v)throw fail();return b;
}
function plainTxt(bytes){
 let raw;try{raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw fail();}
 raw=raw.replace(/\r\n?/g,'\n');
 if(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(raw))throw fail();
 const lines=raw.split('\n');if(lines.length>5000)throw fail('knowledge_text_limit');
 let content='',segments=[];
 lines.forEach((line,i)=>{const t=line.trim();if(!t)return;if(content)content+='\n\n';const start=content.length;content+=t;segments.push({unit:'line',index:i+1,start,end:content.length});});
 if(!content)throw fail('knowledge_no_text');if(content.length>LIMIT)throw fail('knowledge_text_limit');
 return {content,segments,total_units:lines.length,empty_units:lines.length-segments.length};
}
export async function extractKnowledgeFile(bytes,format){
 if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>MAX_KNOWLEDGE_FILE_BYTES||!['txt','docx','pdf'].includes(format))throw fail('knowledge_file_limit');
 if(format==='txt')return plainTxt(bytes);
 if(active>=2)throw fail('knowledge_import_busy');active++;
 let worker;
 try{
  return await new Promise((resolve,reject)=>{
   let finished=false,timer;
   const finish=(error,value)=>{if(finished)return;finished=true;clearTimeout(timer);if(error)reject(error);else resolve(value);};
   worker=new Worker(new URL('./knowledge-file-worker.js',import.meta.url),{workerData:{bytes:new Uint8Array(bytes),format},env:{},stdout:true,stderr:true,resourceLimits:{maxOldGenerationSizeMb:128,maxYoungGenerationSizeMb:32,stackSizeMb:4}});
   worker.stdout?.resume();worker.stderr?.resume();
   worker.once('message',r=>{if(r?.ok&&r.value&&typeof r.value.content==='string'&&r.value.content.length<=LIMIT&&Array.isArray(r.value.segments))finish(null,r.value);else finish(fail(Object.hasOwn(errors,r?.code)?r.code:'knowledge_file_invalid'));});
   worker.once('error',()=>finish(fail()));worker.once('exit',()=>finish(fail()));
   timer=setTimeout(()=>finish(fail('knowledge_file_limit')),12000);
  });
 }finally{if(worker)await worker.terminate().catch(()=>{});active--;}
}
export const sourceHash=bytes=>hash(bytes);
export const importDigest=(format,sha,content,segments)=>hash(JSON.stringify([format,sha,content,segments]));
export const importPreviewId=()=>randomBytes(24).toString('hex');
