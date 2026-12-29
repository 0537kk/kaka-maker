import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
test('local PCM conversion from synthetic frames is canonical and bounded',async()=>{
 const {prepareCapturedPcm,preflightMp3}=await import('../src/local-speech.mjs');
 const good=await prepareCapturedPcm([new Float32Array(48000).fill(.25)],48000);
 assert.equal(good.sampleCount,16000);assert.equal(good.durationMs,1000);assert.match(good.audioHash,/^[a-f0-9]{64}$/);
 assert.ok(good.audioDataUri.startsWith('data:audio/wav;base64,'));
 await assert.rejects(()=>prepareCapturedPcm([new Float32Array(48001)],96000),/采样率/);
 await assert.rejects(()=>prepareCapturedPcm([new Float32Array(15999)],16000),/1–60/);
 // 44.1kHz MPEG1 Layer III 128kbps frames, bounded exact stream
 const frame=Buffer.alloc(417);frame.set([0xff,0xfb,0x90,0x00]);const mp3=Buffer.concat(Array.from({length:40},()=>frame));
 const info=preflightMp3(mp3);assert.equal(info.rate,44100);assert.ok(info.duration>1&&info.duration<2);
 assert.throws(()=>preflightMp3(Buffer.concat([mp3,Buffer.from('not audio')])));
 assert.throws(()=>preflightMp3(Buffer.concat(Array.from({length:2500},()=>frame))));
});
test('native mic permit requires an explicit current main-frame audio-only lease, rejects iframe/camera and revokes',()=>{
 const {createMicPermission}=require('../electron/mic-policy.cjs');
 let current=true,stopped=[];const frame={url:'http://127.0.0.1:5173/'};
 const wc={getURL:()=>frame.url,mainFrame:frame};const other={...wc};const owner=()=>wc;
 const p=createMicPermission({owner,trustedUrl:()=>frame.url,isCurrent:()=>current,onStop:r=>stopped.push(r),schedule:()=>1,cancelSchedule:()=>{}});
 const check=(contents=wc,type='audio',main=true)=>p.check(contents,'media','http://127.0.0.1:5173',{mediaType:type,isMainFrame:main,requestingUrl:frame.url});
 assert.equal(check(),false);
 assert.throws(()=>p.begin({sender:wc,senderFrame:{url:frame.url}},'mic-1'));
 p.begin({sender:wc,senderFrame:frame},'mic-1');
 assert.equal(check(),true);assert.equal(check(other),false);assert.equal(check(wc,'video'),false);assert.equal(check(wc,'audio',false),false);
 assert.equal(p.request(wc,'display-capture',{mediaTypes:['audio'],isMainFrame:true,requestingUrl:frame.url}),false);
 assert.equal(p.request(wc,'media',{mediaTypes:['audio','video'],isMainFrame:true,requestingUrl:frame.url}),false);
 assert.equal(p.request(wc,'media',{mediaTypes:['audio'],isMainFrame:true,requestingUrl:frame.url}),true);
 current=false;assert.equal(check(),false);p.revoke();assert.deepEqual(stopped,['mic-1']);
});
test('recording controller stops all tracks, bounds capture, and does not use a late microphone grant',async()=>{
 const {createLocalRecorder}=await import('../src/local-recorder.mjs');
 let resolve,stops=0,closed=0,started=0;
 const stream={getTracks:()=>[{stop:()=>++stops}]};
 class Context{sampleRate=16000;audioWorklet={addModule:async()=>{}};destination={};async resume(){} async close(){closed++;}createMediaStreamSource(){started++;return {connect(){},disconnect(){}};}}
 class Worklet{port={onmessage:null};connect(){}disconnect(){}}
 const pending=createLocalRecorder({AudioContextClass:Context,AudioWorkletNodeClass:Worklet,acquire:()=>new Promise(r=>resolve=r),moduleUrl:'fixture',onEnd(){}});
 await Promise.resolve();pending.cancel();resolve(stream);await pending.ready;assert.equal(stops,1);assert.equal(closed,1);assert.equal(started,0);
 let processor,result;
 class Node extends Worklet{constructor(){super();processor=this;}}
 const live=createLocalRecorder({AudioContextClass:Context,AudioWorkletNodeClass:Node,acquire:async()=>stream,moduleUrl:'fixture',onEnd:r=>{result=r;}});
 await live.ready;processor.port.onmessage({data:new Float32Array(16000).fill(.125)});await live.stop();assert.equal(result.sampleCount,16000);assert.equal(stops,2);assert.equal(closed,2);
});
