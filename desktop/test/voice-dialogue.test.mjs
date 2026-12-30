import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {syntheticSharedPackage} from './fixtures/package-entitlement.mjs';
import voice from '../electron/voice-dialogue.cjs';
import asr from '../electron/asr-policy.cjs';

const model={id:'kaka-realtime',modality:'realtime',provider:'custom-speech',provider_label:'Speech',
  provider_host:'speech.example',upstream_model:'fixture-audio',binding_version:'a'.repeat(64),
  price_per_minute:120,voice:'alloy',dialogue_path:voice.PATH};
const scope={projectId:'fixture',expectedEpoch:4,expectedGeneration:7,dialogId:randomUUID()};
const wav=Buffer.alloc(32044);
wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);
wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(32000,40);
const audioDataUri='data:audio/wav;base64,'+wav.toString('base64');
function fixture(){
  const posts=[],state={model:{...model},entitlement:syntheticSharedPackage()};
  const client=voice.createVoiceDialogue({
    checkProject(env){assert.equal(env.projectId,scope.projectId);return {meetingId:14};},
    checkClassroom(source,epoch,opts){assert.equal(source.meetingId,14);assert.equal(epoch,4);assert.ok(opts.needsQuota);},
    idle:()=>!client.busy(),
    async cloudFetch(method,path,body,timeout,token,options){
      assert.ok(options.noRedirect);
      if(method==='GET')return {ok:true,data:{data:{package_entitlement:state.entitlement,voice_dialogue_model:state.model}}};
      posts.push(body);
      assert.equal(path,voice.PATH);assert.ok(options.noStore);
      if(state.wait)await state.wait(options.signal);
      return {ok:true,data:{data:{model:model.id,provider:model.provider,upstream_model:model.upstream_model,
        session_id:'d'.repeat(48),request_id:body.request_id,turn:body.expected_turn+1,meeting:{id:14},
        balance_points:120,usage:{duration_ms:1000,price_per_minute:120,points:state.points??2},
        transcript:'你好',audio_data_uri:audioDataUri}}};
    },
  });
  const send=(params={})=>client.request('turn',{...scope,binding:model,expectedTurn:0,requestId:randomUUID(),
    confirmed:true,estimatedPoints:2,audioDataUri,expectedAudioHash:asr.canonicalWav(audioDataUri).audioHash,...params});
  return {client,state,posts,send,start:()=>client.request('config',scope)};
}

test('only confirmed turns travel to the pinned service and the renderer never sees a server session ID',async()=>{
  const {client,posts,send,start}=fixture();
  assert.deepEqual((await start()).data,model);
  for(const change of [{confirmed:false},{expectedAudioHash:'0'.repeat(64)},{estimatedPoints:1},{expectedTurn:1},{session_id:'forged'}])
    assert.equal((await send(change)).ok,false);
  assert.equal(posts.length,0);
  const r=await send();assert.equal(r.ok,true);assert.equal(r.data.points,2);assert.equal(r.data.turn,1);
  assert.equal(JSON.stringify(r).includes('d'.repeat(48)),false);
  assert.equal(posts[0].meeting_id,14);assert.equal(posts[0].session_id,undefined);
  assert.equal((await send()).ok,false);
  assert.equal((await send({expectedTurn:1})).data.turn,2);
  assert.equal(posts[1].session_id,'d'.repeat(48));
  await client.request('end',scope);
  assert.equal((await send({expectedTurn:2})).ok,false);assert.equal(posts.length,2);
});
test('reject changed prices, unavailable entitlements and inconsistent usage',async()=>{
  const {start,send,posts,state}=fixture();
  await start();state.model.price_per_minute=60;
  assert.equal((await send()).error.code,'voice_model_changed');
  state.model.price_per_minute=120;state.entitlement=null;
  assert.equal((await send()).error.code,'package_entitlement_unverified');
  assert.equal(posts.length,0);
  state.entitlement=syntheticSharedPackage();state.points=200;
  assert.equal((await send()).error.code,'invalid_voice_response');
});
test('ending a turn cancels its request, ignores late audio and releases the busy state',async()=>{
  const {start,send,client,state,posts}=fixture();
  await start();
  let started;
  const ready=new Promise(resolve=>{started=resolve;});
  state.wait=signal=>new Promise(resolve=>{started();signal.addEventListener('abort',resolve,{once:true});});
  const pending=send();await ready;
  assert.ok(client.busy());assert.equal((await send()).error.code,'voice_busy');
  await client.request('end',scope);
  assert.equal((await pending).error.code,'voice_cancelled');assert.equal(client.busy(),false);
  assert.equal(posts.length,1);
});
