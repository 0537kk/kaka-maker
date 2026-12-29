import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
export function wav({rate=48000,channels=2,frames=60000,left=4000,right=-2000,extra=true,fmt=1,bits=16}={}){
 const fmtBody=Buffer.alloc(16);fmtBody.writeUInt16LE(fmt);fmtBody.writeUInt16LE(channels,2);fmtBody.writeUInt32LE(rate,4);fmtBody.writeUInt32LE(rate*channels*(bits/8),8);fmtBody.writeUInt16LE(channels*(bits/8),12);fmtBody.writeUInt16LE(bits,14);
 const pcm=Buffer.alloc(frames*channels*(bits/8));if(bits===16)for(let i=0;i<frames;i++)for(let c=0;c<channels;c++)pcm.writeInt16LE(c?right:left,(i*channels+c)*2);
 const chunk=(name,data)=>{const h=Buffer.alloc(8);h.write(name,0,4,'ascii');h.writeUInt32LE(data.length,4);return Buffer.concat([h,data,...(data.length%2?[Buffer.alloc(1)]:[])]);};
 const chunks=[chunk('fmt ',fmtBody),...(extra?[chunk('LIST',Buffer.from('INFOPrivateName\u0000SYNTHETIC PRIVATE METADATA')),chunk('JUNK',Buffer.from('PRIVATE FILENAME'))]:[]),chunk('data',pcm)];
 const h=Buffer.alloc(12);h.write('RIFF',0);h.writeUInt32LE(4+chunks.reduce((n,c)=>n+c.length,0),4);h.write('WAVE',8);return Buffer.concat([h,...chunks]);
}
const binding={id:'kaka-asr',modality:'asr',provider:'openai-compatible-asr',provider_label:'测试语音服务',provider_host:'asr.fixture.invalid',upstream_model:'speech/model-v1',binding_version:'a'.repeat(64),price_per_minute:120,transcribe_path:'/api/org/ai/asr-transcribe',meeting_transcribe_path:'/api/org/ai/asr-transcribe/meetings/{meetingId}'};
const base64=b=>'data:audio/wav;base64,'+Buffer.from(b).toString('base64');
test('显式PCM WAV本机预检和准确重编码：metadata剥除，48k stereo混音为mono16k16-bit，hash与发包一致',async()=>{
 const {inspectAsrWav,canonicalizeAsrWav,prepareAsrAudio}=await import('../src/asr-audio.mjs');
 const source=wav(),info=inspectAsrWav(source);
 assert.equal(info.rate,48000);assert.equal(info.channels,2);assert.equal(info.frames,60000);
 const result=canonicalizeAsrWav(source);assert.equal(result.sampleCount,20000);assert.equal(result.durationMs,1250);
 const out=Buffer.from(result.bytes);assert.equal(out.length,44+40000);assert.equal(out.readUInt16LE(22),1);assert.equal(out.readUInt32LE(24),16000);assert.equal(out.readUInt16LE(34),16);assert.equal(out.readInt16LE(44),1000);
 assert.equal(out.includes(Buffer.from('PrivateName')),false);assert.equal(out.includes(Buffer.from('PRIVATE FILENAME')),false);
 const prepared=await prepareAsrAudio(new File([source],'私有名字.wav',{type:'audio/wav'}));assert.equal(prepared.audioDataUri,base64(out));assert.equal(prepared.audioHash,createHash('sha256').update(out).digest('hex'));assert.equal(prepared.sampleCount,20000);assert.equal(prepared.durationMs,1250);
 const up=canonicalizeAsrWav(wav({rate:8000,channels:1,frames:8000,left:-1000,extra:false}));assert.equal(up.sampleCount,16000);assert.equal(Buffer.from(up.bytes).readInt16LE(44),-1000);
});
test('严格RIFF/PCM预检拒绝伪装、压缩、重复不完整数据、异常帧、超时和过大输入',async()=>{
 const {inspectAsrWav,canonicalizeAsrWav,prepareAsrAudio}=await import('../src/asr-audio.mjs');
 const source=wav({rate:16000,channels:1,frames:16000,extra:false}),badSize=Buffer.from(source);badSize.writeUInt32LE(badSize.length-9,4);
 const repeat=Buffer.concat([source,source.subarray(36)]);repeat.writeUInt32LE(repeat.length-8,4);
 const badAlign=Buffer.from(source);badAlign.writeUInt16LE(3,32);
 const badList=Buffer.from(wav());badList.write('wavl',44);
 for(const bad of [Buffer.from('ID3 fake mp3'),badSize,repeat,badAlign,badList,source.subarray(0,-1),wav({rate:6000,frames:6000}),wav({rate:96000,frames:96000}),wav({channels:3,frames:48000}),wav({fmt:3,rate:16000,frames:16000,bits:32}),wav({rate:16000,frames:15999}),wav({rate:16000,frames:960001}),Buffer.alloc(16*1024*1024+1)])assert.throws(()=>inspectAsrWav(bad));
 assert.throws(()=>canonicalizeAsrWav(wav({fmt:3,rate:16000,frames:16000,bits:32})));
 await assert.rejects(prepareAsrAudio(new File([source],'fake.mp3',{type:'audio/mpeg'})));
 const max=canonicalizeAsrWav(wav({rate:16000,channels:1,frames:960000,extra:false}));assert.equal(max.bytes.byteLength,1920044);
});
test('原生ASR策略固定真实服务binding+canonical SHA，拒未确认、metadata、URL、外部路径和模型/价格替换',()=>{
 const {normalizeAsrBinding,validateAsrRequest,asrPoints,matchesAsrBinding,asrMeetingPath,assertAsrResult}=require('../electron/asr-policy.cjs');
 const cleanWav=wav({rate:16000,channels:1,frames:16000,extra:false}),audioHash=createHash('sha256').update(cleanWav).digest('hex');
 const input={confirmed:true,audio_data_uri:base64(cleanWav),request_id:'asr-test-unique-1234',expected_provider:binding.provider,expected_upstream_model:binding.upstream_model,expected_binding_version:binding.binding_version};
 const b=normalizeAsrBinding(binding);assert.equal(b.provider_host,binding.provider_host);assert.equal(b.price_per_minute,120);
 const parsed=validateAsrRequest(input,audioHash);assert.equal(parsed.sampleCount,16000);assert.equal(parsed.durationMs,1000);assert.equal(parsed.body.audio_data_uri,input.audio_data_uri);assert.equal(asrPoints(b,parsed.sampleCount),2);
 assert.equal(matchesAsrBinding(parsed.body,b),true);assert.equal(matchesAsrBinding(parsed.body,{...b,binding_version:'b'.repeat(64)}),false);
 assert.equal(asrMeetingPath(12),'/api/org/ai/asr-transcribe/meetings/12');assert.throws(()=>asrMeetingPath('12'));
 for(const invalid of [{...input,confirmed:false},{...input,request_id:'x'},{...input,audio_data_uri:'https://evil.invalid/a.wav'},{...input,file_path:'/private/file.wav'},{...input,meeting_id:12},{...input,audio_data_uri:base64(wav({rate:16000,channels:1,frames:16000,extra:true}))}])assert.throws(()=>validateAsrRequest(invalid,audioHash));
 assert.throws(()=>validateAsrRequest(input,'b'.repeat(64)));
 for(const bad of [{...binding,provider_host:'https://evil.invalid/path'},{...binding,provider_label:'bad\nlabel'},{...binding,price_per_minute:0},{...binding,transcribe_path:'https://evil.invalid'}])assert.equal(normalizeAsrBinding(bad),null);
 const data={text:'纯文字 <script>不执行</script>',model:binding.id,provider:binding.provider,provider_label:binding.provider_label,upstream_model:binding.upstream_model,usage:{duration_ms:1000,points:2},balance_points:999,meeting:null,request_id:input.request_id};
 assert.equal(assertAsrResult({data},parsed,b,null).text,data.text);
 for(const bad of [{...data,request_id:'other-request-1234'},{...data,usage:{duration_ms:1000,points:99}},{...data,meeting:{id:12,cap_per_student:3}},{...data,upstream_model:'another'}])assert.throws(()=>assertAsrResult({data:bad},parsed,b,null));
});
