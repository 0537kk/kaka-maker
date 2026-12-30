import test from 'node:test';import assert from 'node:assert/strict';
import {parseAsrConfig,initialAsrForm,changeAsrField,buildAsrConfig,asrStatus,validateAsrBase} from '../src/pages/asr-config.js';
const blank={id:'kaka-asr',provider:'openai-compatible-asr',provider_label:'',base_url:'',upstream_model:'',enabled:false,compatible_confirmed:false,price_per_minute:0,key_configured:false,key_hint:null,ready:false,revision:1,allowed_hosts:['api.openai.com','speech.fixture.invalid'],test_loopback_allowed:false};
const filled={...blank,provider_label:'语音',base_url:'https://api.openai.com/v1',upstream_model:'actual-model',price_per_minute:17,key_configured:true,compatible_confirmed:true,revision:2};
test('ASR DTO placeholder is not live, whitelist and loopback gate reject unapproved endpoints',()=>{
 assert.equal(asrStatus(parseAsrConfig({data:blank})).label,'未配置 · 已停用');
 for(const v of ['http://api.openai.com/v1','https://api.openai.com.evil/v1','https://user@api.openai.com/v1','https://api.openai.com:8080/v1','https://api.openai.com/v1?key=abc','https://api.openai.com/v1/audio/transcriptions','https://api.openai.com/v1/%2f','https://api.openai.com/v1/../v2','https://127.0.0.1/v1'])assert.throws(()=>validateAsrBase(v,blank));
 assert.equal(validateAsrBase('https://speech.fixture.invalid/compatible-mode/v1/',blank),'https://speech.fixture.invalid/compatible-mode/v1');
 assert.throws(()=>validateAsrBase('http://127.0.0.1:8888/v1',blank));assert.equal(validateAsrBase('http://127.0.0.1:8888/v1',{...blank,test_loopback_allowed:true}),'http://127.0.0.1:8888/v1');
 assert.notEqual(asrStatus({...filled,enabled:true,ready:false}).label,'已启用 · 配置就绪');
});
test('ASR config binding requires explicit confirmation and independent exact key/price; changed address cannot reuse old secret',()=>{
 let f={...initialAsrForm(blank),provider_label:'合法供应商',base_url:'https://api.openai.com/v1',upstream_model:'real-model',api_key:'fake-key-1234',enabled:false};
 assert.throws(()=>buildAsrConfig(blank,f),/确认/);f.confirmCompatible=true;
 assert.deepEqual(buildAsrConfig(blank,f),{revision:1,enabled:false,provider_label:'合法供应商',base_url:'https://api.openai.com/v1',upstream_model:'real-model',api_key:'fake-key-1234',confirm_asr_compatible:true});
 assert.throws(()=>buildAsrConfig(blank,{...f,enabled:true}),/积分计费/);
 assert.equal(Object.hasOwn(buildAsrConfig(blank,{...f,price_per_minute:'12'}),'price_per_minute'),false);
 const old={...filled,enabled:true,ready:true};let changed=changeAsrField(initialAsrForm(old),'base_url','https://speech.fixture.invalid/v1');assert.equal(changed.enabled,false);assert.equal(changed.confirmCompatible,false);assert.equal(changed.api_key,'');
 assert.throws(()=>buildAsrConfig(old,{...changed,confirmCompatible:true}),/重新填写/);
 assert.equal(buildAsrConfig(filled,{...initialAsrForm(filled),enabled:true}).enabled,true);assert.equal(Object.hasOwn(buildAsrConfig(filled,initialAsrForm(filled)),'api_key'),false);
});
