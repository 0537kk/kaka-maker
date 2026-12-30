import test from 'node:test';
import assert from 'node:assert/strict';
import {CAPABILITIES,fixedRows,priceBody,preview,bindingBody,connectionBody,acceptsProvider,impactLabel,keyStatus} from '../src/pages/ai-capabilities.js';

const ark={provider:'doubao',label:'豆包',enabled:true,key_configured:true};
const openai={provider:'custom-speech',protocol:'openai',enabled:true,key_configured:true};
const audio={provider:'doubao',modality:'audio',price_per_call:4,upstream_model:'speech',enabled:1};
const models=[{name:'kaka-code'},{name:'kaka-vision'},{...audio,name:'kaka-voice'},
  {...audio,name:'kaka-podcast',upstream_model:'program',price_per_call:0,enabled:0}];
const rows=fixedRows(models,[ark,openai],{revision:2,enabled:false,price_per_minute:30});
test('the seven rows use logical IDs and keep audio programs, voiceover and ASR distinct',()=>{
  assert.deepEqual(rows.map(x=>x.label),['对话','生成图片','生成视频','生成播客','生成配音','语音听写','语音对话']);
  assert.equal(rows[0].missing,true);
  assert.equal(rows[3].status,'待定价');assert.equal(rows[4].status,'已启用');
  assert.equal(rows[5].revision,2);assert.equal(rows[6].ready,false);
  assert.equal(impactLabel(['kaka-voice','kaka-podcast','kaka-code']),'生成配音、生成播客、1 个历史绑定');
});
test('a price edit only sends the selected tariff and the ASR revision when applicable',()=>{
  assert.deepEqual(priceBody(rows[5],{price_per_minute:'15',enabled:true}),{price_per_minute:15,revision:2});
  assert.deepEqual(priceBody(rows[6],{price_per_call:45,provider:'custom-speech'}),{price_per_call:45});
  assert.equal(preview(rows[0],{input_price:'1.1',output_price:'3'})[1],3);
  assert.equal(preview(rows[4],rows[4])[1],4);
  assert.equal(preview(rows[5],rows[5])[1],15);
  for(const val of [0,1.1,-1,Infinity,'','1e3'])assert.throws(()=>priceBody(rows[3],{price_per_call:val}));
});
test('connection, modality and pricing validation before enabling a binding',()=>{
  assert.equal(acceptsProvider('kaka-realtime',openai),true);
  assert.equal(acceptsProvider('kaka-realtime',ark),false);
  assert.equal(acceptsProvider('kaka-video',openai),false);
  assert.equal(acceptsProvider('kaka-asr',openai),false);
  const draft={provider:ark.provider,enabled:true,upstream_model:'program',options:{duration:'3',speakers:'2'}};
  assert.throws(()=>bindingBody(rows[3],draft,ark),/单价/);
  assert.deepEqual(bindingBody(rows[3],{...draft,enabled:false},ark).options,{duration:3,speakers:2});
  assert.equal(preview(rows[6],{price_per_call:3})[1],2);
  assert.equal(CAPABILITIES.filter(r=>r.unit==='分钟').length,2);
  const body={...openai,label:'Speech',base_url:'https://api.openai.com/v1',api_key:''};
  assert.equal(keyStatus({...openai,key_hint:'unsafe-secret'}),'已加密保存');
  assert.throws(()=>connectionBody({...body,provider:'custom--bad'},null,[],[]),/标识/);
  assert.throws(()=>connectionBody(body,body,[],['kaka-chat']),/影响/);
  assert.throws(()=>connectionBody({...body,base_url:'https://changed.invalid'},body,[],[]),/重新填写/);
  assert.equal(Object.hasOwn(connectionBody({...body,confirmed:true},body,[],['kaka-chat']),'api_key'),false);
});
