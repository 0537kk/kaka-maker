import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
test('reference native DTO refuses unchecked modes/paths and requires current exact binding quote',()=>{
 const p=require('../electron/reference-media-policy.cjs');
 const binding={id:'kaka-video',provider:'doubao',provider_label:'豆包',provider_host:'ark.cn-beijing.volces.com',upstream_model:'doubao-seedance-2-0-260128',modes:['first_frame','reference_image'],price_per_call:50,binding_version:'a'.repeat(64)};
 assert.deepEqual(p.normalizeReferenceModels([binding]),[binding]);
 assert.deepEqual(p.normalizeReferenceModels([{...binding,modes:['unknown']},{...binding,provider_host:'https://bad.example'}]),[]);
 assert.equal(p.referenceBindingMatches({mode:'first_frame',expected_provider:'doubao',expected_upstream_model:binding.upstream_model,expected_binding_version:binding.binding_version,expected_points:50},binding),true);
 assert.equal(p.referenceBindingMatches({mode:'first_frame',expected_provider:'doubao',expected_upstream_model:binding.upstream_model,expected_binding_version:binding.binding_version,expected_points:49},binding),false);
 assert.throws(()=>p.referencePath('https://bad.example',33));
 assert.throws(()=>p.referencePath('video','../44'));
 assert.equal(p.referencePath('video',33),'/api/org/ai/reference-media/video/meetings/33');
 assert.throws(()=>p.checkReferenceResult({data:{model:'kaka-video',provider:'doubao',upstream_model:binding.upstream_model,points:50,task_id:'https://bad',status:'queued',request_id:'fixture-request'}} ,binding,'fixture-request'));
});
