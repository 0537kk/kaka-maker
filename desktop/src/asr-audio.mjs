// Explicitly selected PCM WAV only. No microphone, browser decoding of
// arbitrary containers, remote media, paths, project reads or metadata export.
export const MAX_ASR_INPUT_BYTES=16*1024*1024;
export const OUTPUT_RATE=16000,MIN_ASR_SAMPLES=16000,MAX_ASR_SAMPLES=960000;
const MIN_RATE=8000,MAX_RATE=48000,MAX_METADATA=1024*1024,MAX_CHUNKS=256;
const META=new Set(['JUNK','PAD ','LIST','bext','iXML','ID3 ','id3 ','cue ','smpl','fact','PEAK','DISP','FLLR','cart','plst']);
const getBytes=v=>v instanceof Uint8Array?v:new Uint8Array(v);
const ascii=(b,p,n)=>String.fromCharCode(...b.subarray(p,p+n));
const fail=(message='仅支持格式完好的 PCM 16-bit WAV 文件。')=>{throw Error(message);};
const cancelled=active=>{if(!active())throw Object.assign(Error('已取消本地音频准备。'),{code:'cancelled'});};
export function inspectAsrWav(input){
 const b=getBytes(input);
 if(b.length<44||b.length>MAX_ASR_INPUT_BYTES)fail('请选择不超过 16 MiB 的 PCM WAV 音频。');
 const v=new DataView(b.buffer,b.byteOffset,b.byteLength);
 if(ascii(b,0,4)!=='RIFF'||ascii(b,8,4)!=='WAVE'||v.getUint32(4,true)!==b.length-8)fail();
 let p=12,fmt=null,data=null,metadata=0,count=0;
 while(p<b.length){
   if(++count>MAX_CHUNKS||p+8>b.length)fail('WAV 音频块不完整或数量过多。');
   const type=ascii(b,p,4),size=v.getUint32(p+4,true),start=p+8,end=start+size,padded=end+(size&1);
   if(end>b.length||padded>b.length)fail('WAV 音频块不完整。');
   if(type==='fmt '){
     if(fmt||data||(size!==16&&size!==18)||size===18&&v.getUint16(start+16,true)!==0)fail();
     const tag=v.getUint16(start,true),channels=v.getUint16(start+2,true),rate=v.getUint32(start+4,true),byteRate=v.getUint32(start+8,true),align=v.getUint16(start+12,true),bits=v.getUint16(start+14,true);
     if(tag!==1||bits!==16||!([1,2].includes(channels))||rate<MIN_RATE||rate>MAX_RATE||align!==channels*2||byteRate!==rate*align)
       fail('仅支持无压缩 PCM 16-bit、单声道或双声道、8–48 kHz WAV 音频。');
     fmt={rate,channels,align};
   }else if(type==='data'){
     if(!fmt||data||size%fmt.align!==0||size===0)fail('WAV 数据、声道或样本帧不完整。');
     data={start,size,frames:size/fmt.align};
   }else if(META.has(type)){
     metadata+=size;
     if(metadata>MAX_METADATA)fail('音频元数据过大，请先在本机另存为标准 PCM WAV。');
     // LIST/wavl describes alternate audio segments, not metadata. Refuse
     // ambiguous containers instead of silently selecting only one segment.
     if(type==='LIST'&&(size<4||!['INFO','adtl'].includes(ascii(b,start,4))))fail('不支持包含分段音频的 WAV。');
   }else fail('WAV 包含未知音频块，请先在本机另存为标准 PCM WAV。');
   p=padded;
 }
 if(p!==b.length||!fmt||!data)fail();
 if(data.frames<fmt.rate||data.frames>fmt.rate*60)fail('请选择 1–60 秒的语音音频。');
 return {...fmt,dataOffset:data.start,dataBytes:data.size,frames:data.frames,durationMs:data.frames*1000/fmt.rate};
}
function putAscii(b,p,s){for(let i=0;i<s.length;i++)b[p+i]=s.charCodeAt(i);}
export function canonicalizeAsrWav(input,{active=()=>true}={}){
 cancelled(active);
 const b=getBytes(input),info=inspectAsrWav(b),src=new DataView(b.buffer,b.byteOffset,b.byteLength);
 const {channels,rate,frames,dataOffset,align}=info;
 const sampleCount=Math.floor(frames*OUTPUT_RATE/rate);
 if(sampleCount<MIN_ASR_SAMPLES||sampleCount>MAX_ASR_SAMPLES)fail('重采样后的语音必须为 1–60 秒。');
 const bytes=new Uint8Array(44+sampleCount*2),v=new DataView(bytes.buffer),length=sampleCount*2;
 putAscii(bytes,0,'RIFF');v.setUint32(4,bytes.length-8,true);putAscii(bytes,8,'WAVEfmt ');
 v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,OUTPUT_RATE,true);v.setUint32(28,OUTPUT_RATE*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);putAscii(bytes,36,'data');v.setUint32(40,length,true);
 const ratio=rate/OUTPUT_RATE;
 const mono=i=>{const off=dataOffset+i*align,one=src.getInt16(off,true);return channels===1?one:(one+src.getInt16(off+2,true))/2;};
 for(let j=0;j<sampleCount;j++){
   if((j&8191)===0)cancelled(active);
   let sample;
   if(rate===OUTPUT_RATE)sample=mono(j);
   else if(rate<OUTPUT_RATE){
     const pos=j*ratio,i=Math.floor(pos),frac=pos-i;
     sample=mono(i)*(1-frac)+mono(Math.min(i+1,frames-1))*frac;
   }else{
     // Bounded area-average low-pass when downsampling speech. Every output
     // sample comes only from the known existing PCM frames.
     const from=j*ratio,to=Math.min(frames,(j+1)*ratio),first=Math.floor(from),last=Math.min(frames-1,Math.ceil(to)-1);
     let sum=0;
     for(let i=first;i<=last;i++)sum+=mono(i)*(Math.min(to,i+1)-Math.max(from,i));
     sample=sum/(to-from);
   }
   v.setInt16(44+j*2,Math.max(-32768,Math.min(32767,Math.round(sample))),true);
 }
 cancelled(active);
 return {bytes,sampleCount,durationMs:sampleCount/16};
}
function toBase64(bytes){let binary='';for(let p=0;p<bytes.length;p+=0x8000)binary+=String.fromCharCode(...bytes.subarray(p,p+0x8000));return btoa(binary);}
export async function prepareAsrAudio(file,{active=()=>true}={}){
 if(!file||typeof file.arrayBuffer!=='function'||!Number.isSafeInteger(file.size)||file.size<44||file.size>MAX_ASR_INPUT_BYTES)fail('请选择一段不超过 16 MiB 的本地 PCM WAV 语音。');
 const type=String(file.type||'').toLowerCase();
 if(type&&!['audio/wav','audio/x-wav','audio/wave','audio/vnd.wave','application/octet-stream'].includes(type))fail('仅支持 PCM WAV 语音，不支持 MP3 或其他音频容器。');
 cancelled(active);
 const raw=new Uint8Array(await file.arrayBuffer());cancelled(active);
 if(raw.length!==file.size)fail('本地文件在读取时发生变化，请重新选择。');
 const encoded=canonicalizeAsrWav(raw,{active});
 if(!globalThis.crypto?.subtle)fail('当前环境无法核对音频哈希，请重新打开工作台。');
 const digest=await globalThis.crypto.subtle.digest('SHA-256',encoded.bytes);cancelled(active);
 const audioHash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
 return {audioDataUri:'data:audio/wav;base64,'+toBase64(encoded.bytes),audioHash,sampleCount:encoded.sampleCount,durationMs:encoded.durationMs,bytes:encoded.bytes.length};
}
