import {prepareCapturedPcm} from './local-speech.mjs';
// No worklet output is audible; only bounded PCM frames from one explicitly
// requested stream enter native memory, and no encoded original is retained.
export function createLocalRecorder({AudioContextClass=globalThis.AudioContext,AudioWorkletNodeClass=globalThis.AudioWorkletNode,
 acquire,moduleUrl,onEnd=()=>{},onError=()=>{},onReady=()=>{},onProgress=()=>{},onRelease=()=>{}}){
 if(!AudioContextClass||!AudioWorkletNodeClass||typeof acquire!=='function')throw Error('本机不支持受控麦克风录音。');
 const context=new AudioContextClass({sampleRate:48000});
 let live=true,stopped=false,stream,node,source,timer,frames=0,chunks=[],started=false,released=false;
 const release=()=>{
  if(released)return;released=true;
  clearTimeout(timer);timer=null;
  if(node){node.port.onmessage=null;try{node.disconnect();}catch{}}
  try{source?.disconnect();}catch{}
  for(const track of stream?.getTracks()||[])try{track.stop();}catch{}
  try{void context.close().catch(()=>{});}catch{}
  onRelease();
 };
 const cancel=()=>{if(stopped)return;live=false;stopped=true;chunks=[];release();};
 const stop=async()=>{
  if(stopped)return;stopped=true;release();
  const captured=chunks;chunks=[];
  if(!live)return;
  try{const clip=await prepareCapturedPcm(captured,context.sampleRate,{active:()=>live});if(live)onEnd(clip);}
  catch(e){if(live)onError(e);}
  finally{live=false;}
 };
 // Start resume under the explicit user gesture, before the native lease
 // request awaits. No hardware is accessed until acquire authorizes it.
 const ready=(async()=>{
  try{
   await context.resume();if(!live)return;
   const s=await acquire();if(!live){for(const t of s?.getTracks()||[])t.stop();return;}stream=s;
   if(!Number.isSafeInteger(context.sampleRate)||context.sampleRate<8000||context.sampleRate>48000)throw Error('麦克风采样率不受支持。');
   await context.audioWorklet.addModule(moduleUrl);
   if(!live)return;
   source=context.createMediaStreamSource(stream);
   node=new AudioWorkletNodeClass(context,'kaka-bounded-pcm',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1]});
   node.port.onmessage=e=>{
    if(!live||stopped||!(e.data instanceof Float32Array)||e.data.length>16384||!e.data.length)return;
    const rest=context.sampleRate*60-frames,x=e.data.subarray(0,Math.min(rest,e.data.length));chunks.push(x.slice());frames+=x.length;
    onProgress(frames/context.sampleRate);
    if(frames>=context.sampleRate*60)void stop();
   };
   source.connect(node);node.connect(context.destination);
   started=true;onReady();timer=setTimeout(()=>void stop(),60000);
  }catch(e){if(live&&!stopped){cancel();onError(Error('无法开启本机麦克风或录音环境，请核对系统授权后重试。'));}}
 })();
 return {ready,stop:()=>started?stop():Promise.resolve(cancel()),cancel:()=>{if(stopped){live=false;chunks=[];}else cancel();}};
}
