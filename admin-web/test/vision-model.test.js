import test from 'node:test';
import assert from 'node:assert/strict';
import {visionCandidateKind,visionCandidateOptions,initialVisionForm,buildVisionBinding,visionModelRow,visionModelStatus} from '../src/pages/vision-model.js';
import {buildCodeBinding,initialCodeForm,legacySharedIndependentChanges,sharedProviderChange} from '../src/pages/code-model.js';
const vision={id:6,name:'kaka-vision',modality:'vision',provider:'doubao',enabled:0,upstream_model:null,input_price:2,output_price:3};
const code={id:5,name:'kaka-code',modality:'code',provider:'doubao',upstream_model:'bound-code',enabled:1,input_price:2,output_price:3};
const chat={id:1,name:'kaka-chat',provider:'doubao',upstream_model:'bound-chat',enabled:1};
const catalog=[{id:'actual-image-understander',capability:'chat',input_modalities:['text','image'],output_modalities:['text'],vision_compatibility:'compatible'},
 {id:'vision-in-name-only',capability:'chat',vision_compatibility:'unknown'},{id:'text-only',capability:'chat',input_modalities:['text'],output_modalities:['text'],vision_compatibility:'incompatible'},
 {id:'image-maker',capability:'image',input_modalities:['image'],output_modalities:['image'],vision_compatibility:'incompatible'},
 {id:'missing-output',capability:'chat',input_modalities:['image'],vision_compatibility:'unknown'},
 {id:'metadata-without-flag',input_modalities:['image'],output_modalities:['string'],capability:'chat'},
 {id:'fake-flag-without-modalities',capability:'chat',vision_compatibility:'compatible'},
 {id:'mime-aliases',input_modalities:['image_url','text'],output_modalities:['text/plain'],capability:'chat',vision_compatibility:'compatible'},
 {id:'mixed-output',input_modalities:['image'],output_modalities:['text','json'],capability:'chat'},
 {id:'catch-legacy-image-classifier',input_modalities:['image'],output_modalities:['text'],capability:'image',vision_compatibility:'compatible'},
 {id:'explicit-image-generation-task',input_modalities:['image'],output_modalities:['text'],domain:'image generation'}];
const config={providers:[{provider:'doubao',base_url:'https://ark.cn-beijing.volces.com/api/v3',key_configured:true,enabled:false,model_catalog:catalog}],independent_models:[{...code,enabled:true,ready:true,key_configured:true},{...vision,enabled:false,ready:false,key_configured:true}]};

test('vision candidate requires actual image input AND text output metadata, never a vision-looking name or bare compatibility flag',()=>{
 assert.deepEqual(visionCandidateOptions(catalog).map(m=>m.value),['actual-image-understander','metadata-without-flag','mime-aliases','catch-legacy-image-classifier']);
 assert.equal(visionCandidateKind('explicit-image-generation-task',catalog),'blocked');
 assert.equal(visionCandidateKind('mixed-output',catalog),'blocked');
 assert.equal(visionCandidateKind('vision-in-name-only',catalog),'unknown');
 assert.equal(visionCandidateKind('missing-output',catalog),'unknown');
 assert.equal(visionCandidateKind('fake-flag-without-modalities',catalog),'unknown');
 assert.equal(visionCandidateKind('text-only',catalog),'blocked');
 assert.equal(visionCandidateKind('image-maker',catalog),'blocked');
 assert.equal(visionCandidateKind('arbitrary-vlm-vision',[]),'unknown');
});
test('vision default disabled/no mapping; status is only its own authoritative ready, never code readiness or legacy provider state',()=>{
 const f=initialVisionForm(vision,config);assert.equal(f.provider,'doubao');assert.equal(f.upstream_model,'');assert.equal(f.enabled,false);
 assert.equal(visionModelStatus(vision,config).label,'未配置 · 已停用');
 assert.equal(visionModelRow([code],config).name,'kaka-vision');
 const bound={...vision,upstream_model:'actual-image-understander',enabled:1};
 assert.notEqual(visionModelStatus(bound,config).tone,'green');
 assert.equal(visionModelStatus(bound,{...config,independent_models:[{...bound,enabled:true,ready:true,provider_enabled:false,key_configured:true}]}).label,'已启用 · 配置就绪');
});
test('unknown vision needs explicit image-input/text-output confirmation and sends only its dedicated binding fields',()=>{
 const f={...initialVisionForm(vision,config),upstream_model:'vision-in-name-only',enabled:true};
 assert.throws(()=>buildVisionBinding({model:vision,config,models:[code,vision,chat],form:f}),/图片输入|图像输入/);
 const body=buildVisionBinding({model:vision,config,models:[code,vision,chat],form:{...f,confirmCompatible:true}});
 assert.deepEqual(body,{provider:'doubao',base_url:'https://ark.cn-beijing.volces.com/api/v3',upstream_model:'vision-in-name-only',enabled:true,input_price:2,output_price:3,auto_fill:false,confirm_vision_compatible:true});
 assert.throws(()=>buildVisionBinding({model:vision,config,models:[code],form:{...f,upstream_model:'text-only',confirmCompatible:true}}),/不兼容|不支持/);
 const known=buildVisionBinding({model:vision,config,models:[code],form:{...f,upstream_model:'actual-image-understander',enabled:false}});
 assert.equal(known.enabled,false);assert.equal(known.confirm_vision_compatible,undefined);assert.equal(known.confirm_chat_compatible,undefined);
});
test('shared credential changes require confirmation in both directions and legacy; no cross-slot price/default/enable changes',()=>{
 const v={...initialVisionForm(vision,config),upstream_model:'actual-image-understander',api_key:'synthetic-vision-key'};
 assert.throws(()=>buildVisionBinding({model:vision,config,models:[vision,code,chat],form:v}),/共用连接/);
 const allowed=buildVisionBinding({model:vision,config,models:[vision,code,chat],form:{...v,confirmShared:true}});
 assert.equal(allowed.confirm_shared_provider_change,true);assert.equal(allowed.auto_fill,false);assert.equal(allowed.is_default,undefined);
 const boundVision={...vision,upstream_model:'actual-image-understander'};
 const f={...initialCodeForm(code,config),api_key:'synthetic-code-key'};
 assert.ok(sharedProviderChange(f,config,[code,boundVision]).affected.includes('kaka-vision'));
 assert.throws(()=>buildCodeBinding({model:code,config,models:[code,boundVision],form:{...f,confirmCompatible:true}}),/共用连接/);
 assert.deepEqual(legacySharedIndependentChanges({provider:'doubao',base_url:'https://ark.cn-beijing.volces.com/api/v3',api_key:'synthetic-newkey'},config,[chat,code,boundVision]).sort(),['kaka-code','kaka-vision']);
});
