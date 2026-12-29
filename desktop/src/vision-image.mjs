// Read only an explicitly selected File. Inspect compressed dimensions
// before decoding, render into a bounded canvas, and transmit exactly the
// newly encoded, metadata-free PNG shown in the local preview.
export const MAX_INPUT_BYTES=12*1024*1024;
export const MAX_INPUT_EDGE=8192;
export const MAX_INPUT_PIXELS=16_000_000;
export const MAX_PNG_BYTES=5*1024*1024;
export const MAX_OUTPUT_EDGE=2048;
const MAX_OUTPUT_PIXELS=2_000_000;
const PNG_SIG=[137,80,78,71,13,10,26,10];
const getBytes=v=>v instanceof Uint8Array?v:new Uint8Array(v);
const ascii=(b,p,n)=>String.fromCharCode(...b.subarray(p,p+n));
const u32be=(b,p)=>new DataView(b.buffer,b.byteOffset,b.byteLength).getUint32(p,false);
const u32le=(b,p)=>new DataView(b.buffer,b.byteOffset,b.byteLength).getUint32(p,true);
const u16be=(b,p)=>b[p]*256+b[p+1];
const u16le=(b,p)=>b[p]+b[p+1]*256;
const u24le=(b,p)=>b[p]+b[p+1]*256+b[p+2]*65536;
const invalid=()=>new Error('无法识别图片，支持静态 PNG、JPEG、WebP。');
function bound(width,height,maxEdge=MAX_INPUT_EDGE,maxPixels=MAX_INPUT_PIXELS){
 if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||width>maxEdge||height>maxEdge||width*height>maxPixels)throw Error('图片尺寸或像素过大，请换一张较小的图片。');
 return {width,height};
}
function pngChunks(input){
 const b=getBytes(input);
 if(b.length<45||!PNG_SIG.every((x,i)=>b[i]===x))throw invalid();
 const chunks=[];let p=8,ended=false;
 while(p+12<=b.length){
   const len=u32be(b,p),type=ascii(b,p+4,4),start=p+8,end=start+len+4;
   if(end>b.length||!/^[A-Za-z]{4}$/.test(type))throw invalid();
   chunks.push({type,len,start,end,offset:p});
   p=end;if(type==='IEND'){if(len!==0)throw invalid();ended=true;break;}
 }
 if(!ended||p!==b.length||chunks[0].type!=='IHDR'||chunks[0].len!==13||!chunks.some(c=>c.type==='IDAT')||chunks.filter(c=>c.type==='IHDR').length!==1)throw invalid();
 if(chunks.some(c=>['acTL','fcTL','fdAT'].includes(c.type)))throw Error('不支持动画图片，请选择一张静态图片。');
 return {b,chunks,width:u32be(b,16),height:u32be(b,20)};
}
function jpegSize(b){
 let p=2,dimensions=null;
 while(p<b.length){
   if(b[p++]!==255)throw invalid();
   while(b[p]===255)p++;
   const marker=b[p++];
   if(marker===0xd9||marker===0xda)break;
   if(marker===0x01||marker>=0xd0&&marker<=0xd7)continue;
   if(p+2>b.length)throw invalid();
   const n=u16be(b,p);if(n<2||p+n>b.length)throw invalid();
   if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)){
     if(dimensions||n<8)throw invalid();
     dimensions=bound(u16be(b,p+5),u16be(b,p+3));
   }
   p+=n;
 }
 if(!dimensions)throw invalid();return dimensions;
}
function webpSize(b){
 if(b.length<20||u32le(b,4)+8!==b.length)throw invalid();
 let p=12,container=null,image=null;
 while(p+8<=b.length){
   const type=ascii(b,p,4),n=u32le(b,p+4),start=p+8,end=start+n;
   if(end+(n%2)>b.length)throw invalid();
   if(type==='ANIM'||type==='ANMF')throw Error('不支持动画图片，请选择静态 WebP。');
   if(type==='VP8X'){
     if(container||n!==10)throw invalid();if(b[start]&2)throw Error('不支持动画图片，请选择静态 WebP。');
     container=bound(1+u24le(b,start+4),1+u24le(b,start+7));
   }else if(type==='VP8 '){
     if(image||n<10||b[start+3]!==0x9d||b[start+4]!==1||b[start+5]!==0x2a)throw invalid();
     image=bound(u16le(b,start+6)&0x3fff,u16le(b,start+8)&0x3fff);
   }else if(type==='VP8L'){
     if(image||n<5||b[start]!==0x2f)throw invalid();
     const bits=u32le(b,start+1);image=bound((bits&0x3fff)+1,((bits>>>14)&0x3fff)+1);
   }
   p=end+(n%2);
 }
 if(p!==b.length||!image||container&&(container.width!==image.width||container.height!==image.height))throw invalid();
 return image;
}
export function inspectRaster(input){
 const b=getBytes(input);
 if(!b.length||b.length>MAX_INPUT_BYTES)throw Error('只支持不超过 12 MiB 的单张图片。');
 if(PNG_SIG.every((x,i)=>b[i]===x)){const p=pngChunks(b);return {kind:'png',...bound(p.width,p.height)};}
 if(b[0]===255&&b[1]===216)return {kind:'jpeg',...jpegSize(b)};
 if(b.length>=20&&ascii(b,0,4)==='RIFF'&&ascii(b,8,4)==='WEBP')return {kind:'webp',...webpSize(b)};
 throw invalid();
}
// Canvas has already decoded and redrawn pixels. Keep only PNG image data
// chunks, including standard palette/transparency when present; no source
// text, EXIF, color profiles, application chunks or trailing bytes survive.
export function stripCanvasPng(input){
 const {b,chunks,width,height}=pngChunks(input);bound(width,height,MAX_OUTPUT_EDGE,MAX_OUTPUT_EDGE**2);
 const keep=chunks.filter(c=>['IHDR','PLTE','tRNS','IDAT','IEND'].includes(c.type));
 const out=new Uint8Array(8+keep.reduce((n,c)=>n+c.end-c.offset,0));out.set(PNG_SIG);
 let p=8;for(const c of keep){out.set(b.subarray(c.offset,c.end),p);p+=c.end-c.offset;}
 return out;
}
function cancelled(active){if(!active())throw Object.assign(new Error('已取消图片准备。'),{code:'cancelled'});}
function base64(bytes){let binary='';for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(binary);}
export async function prepareVisionImage(file,{active=()=>true}={}){
 if(!file||typeof file.arrayBuffer!=='function'||!Number.isSafeInteger(file.size)||file.size<1||file.size>MAX_INPUT_BYTES)throw Error('请选择一张不超过 12 MiB 的 PNG、JPEG 或 WebP 图片。');
 cancelled(active);
 const bytes=new Uint8Array(await file.arrayBuffer());cancelled(active);
 const header=inspectRaster(bytes);
 const mime={png:'image/png',jpeg:'image/jpeg',webp:'image/webp'}[header.kind];
 if(file.type&&file.type!==mime)throw Error('图片格式与文件类型不一致。');
 if(typeof createImageBitmap!=='function')throw Error('当前本地环境无法安全解码图片。');
 let bitmap,canvas;
 try{
   bitmap=await createImageBitmap(new Blob([bytes],{type:mime}),{imageOrientation:'from-image'});cancelled(active);
   const {width,height}=bound(bitmap.width,bitmap.height);
   if(width*height!==header.width*header.height)throw Error('图片解码尺寸与文件头不一致。');
   let scale=Math.min(1,MAX_OUTPUT_EDGE/Math.max(width,height),Math.sqrt(MAX_OUTPUT_PIXELS/(width*height)));
   canvas=document.createElement('canvas');
   for(let attempt=0;attempt<7;attempt++){
     cancelled(active);canvas.width=Math.max(1,Math.floor(width*scale));canvas.height=Math.max(1,Math.floor(height*scale));
     const ctx=canvas.getContext('2d');if(!ctx)throw Error('本机无法准备图片。');
     ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
     const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));cancelled(active);
     if(!blob)throw Error('本机 PNG 重编码失败。');
     if(blob.size<=MAX_PNG_BYTES){
       const out=stripCanvasPng(new Uint8Array(await blob.arrayBuffer()));cancelled(active);
       if(out.length<=MAX_PNG_BYTES)return {dataUri:'data:image/png;base64,'+base64(out),width:canvas.width,height:canvas.height,bytes:out.length};
     }
     scale*=0.78;
   }
   throw Error('PNG 重编码后仍超过 5 MiB，请选择较简单的图片。');
 }finally{bitmap?.close();if(canvas){canvas.width=0;canvas.height=0;}}
}
