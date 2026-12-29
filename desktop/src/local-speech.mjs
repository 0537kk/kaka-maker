import {prepareAsrAudio,MAX_ASR_INPUT_BYTES} from './asr-audio.mjs';
const fail=m=>{throw Error(m);};
const activeCheck=active=>{if(!active())fail('已取消本地音频准备。');};
export async function prepareCapturedPcm(chunks,rate,{active=()=>true}={}){
 activeCheck(active);
 if(!Number.isSafeInteger(rate)||rate<8000||rate>48000)fail('不支持当前音频采样率，请选择8–48 kHz。');
 if(!Array.isArray(chunks)||chunks.some(c=>!(c instanceof Float32Array)))fail('录音样本无效。');
 const frames=chunks.reduce((n,c)=>n+c.length,0);
 if(frames<rate||frames>rate*60)fail('音频必须为1–60秒。');
 const b=new Uint8Array(44+frames*2),v=new DataView(b.buffer),ascii=(p,s)=>{for(let i=0;i<s.length;i++)b[p+i]=s.charCodeAt(i);};
 ascii(0,'RIFF');v.setUint32(4,b.length-8,true);ascii(8,'WAVEfmt ');v.setUint32(16,16,true);
 v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,rate,true);v.setUint32(28,rate*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);ascii(36,'data');v.setUint32(40,frames*2,true);
 let offset=44;
 for(const c of chunks){activeCheck(active);for(const s of c){if(!Number.isFinite(s))fail('音频样本无效。');v.setInt16(offset,Math.round(Math.max(-1,Math.min(32767/32768,s))*32768),true);offset+=2;}}
 return prepareAsrAudio(new Blob([b],{type:'audio/wav'}),{active});
}
// Full bounded MPEG Layer III frame scan; no arbitrary compressed data passed
// to a bulk decoder until the frame count/rate and total duration are known.
export function preflightMp3(input){
 const b=input instanceof Uint8Array?input:new Uint8Array(input);
 if(b.length<4||b.length>MAX_ASR_INPUT_BYTES)fail('MP3 文件须不超过16 MiB。');
 const ascii=(p,n)=>String.fromCharCode(...b.subarray(p,p+n));let p=0;
 if(ascii(0,3)==='ID3'){
  if(b.length<10||![2,3,4].includes(b[3])||Array.from(b.subarray(6,10)).some(x=>x&128))fail('MP3 元数据不合法。');
  const size=b[6]*2097152+b[7]*16384+b[8]*128+b[9];
  p=10+size+(b[3]===4&&b[5]&16?10:0);
  if(p>b.length||p>1024*1024)fail('MP3 元数据过大。');
 }
 let end=b.length;if(end-p>=128&&ascii(end-128,3)==='TAG')end-=128;
 let rate=0,samples=0,frames=0;
 while(p<end){
  if(p+4>end||b[p]!==255||(b[p+1]&0xe0)!==0xe0)fail('MP3 帧不完整或含不受支持数据。');
  const ver=(b[p+1]>>3)&3,layer=(b[p+1]>>1)&3,br=(b[p+2]>>4)&15,sr=(b[p+2]>>2)&3,pad=(b[p+2]>>1)&1;
  if(ver===1||layer!==1||!br||br===15||sr===3)fail('只支持标准 MPEG Layer III 语音。');
  const hz=[44100,48000,32000][sr]/(ver===3?1:ver===2?2:4);
  const kb=(ver===3?[0,32,40,48,56,64,80,96,112,128,160,192,224,256,320]:[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160])[br];
  if(rate&&rate!==hz)fail('不支持变换采样率的 MP3。');rate=hz;
  const length=Math.floor((ver===3?144000:72000)*kb/hz)+pad;
  if(length<4||p+length>end)fail('MP3 帧长度不合法。');
  p+=length;samples+=ver===3?1152:576;frames++;
  if(samples>rate*60||frames>6000)fail('音频必须为1–60秒。');
 }
 if(!rate||samples<rate||p!==end)fail('音频必须为1–60秒。');
 return {rate,duration:samples/rate,frames};
}
export async function prepareLocalSpeech(file,{active=()=>true,AudioContextClass=globalThis.AudioContext}={}){
 if(!file||typeof file.arrayBuffer!=='function'||file.size>MAX_ASR_INPUT_BYTES)fail('请选择不超过16 MiB的本地 WAV 或 MP3。');
 if(!/\.mp3$/i.test(file.name||'')&&file.type!=='audio/mpeg'&&file.type!=='audio/mp3')return prepareAsrAudio(file,{active});
 activeCheck(active);
 const raw=new Uint8Array(await file.arrayBuffer());activeCheck(active);
 if(raw.length!==file.size)fail('文件在读取时发生变化。');
 preflightMp3(raw);
 if(!AudioContextClass)fail('本机不支持安全的 MP3 解码，请另存为 PCM WAV。');
 const context=new AudioContextClass({sampleRate:48000});
 try{
  const decoded=await context.decodeAudioData(raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.byteLength));activeCheck(active);
  if(![1,2].includes(decoded.numberOfChannels)||decoded.sampleRate<8000||decoded.sampleRate>48000||decoded.length<decoded.sampleRate||decoded.length>decoded.sampleRate*60)fail('实际解码语音不符合1–60秒、单/双声道的限制。');
  const ch=decoded.getChannelData(0),other=decoded.numberOfChannels===2?decoded.getChannelData(1):null,mono=new Float32Array(decoded.length);
  for(let i=0;i<mono.length;i++)mono[i]=other?(ch[i]+other[i])/2:ch[i];
  return await prepareCapturedPcm([mono],decoded.sampleRate,{active});
 }finally{await context.close().catch(()=>{});}
}
