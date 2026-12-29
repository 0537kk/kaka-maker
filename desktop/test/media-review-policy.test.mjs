import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import crypto from 'node:crypto';
const require=createRequire(import.meta.url),p=require('../electron/media-review-policy.cjs');
const proof={id:10,student_id:2,operation:'image_output',direction:'output',status:'approved',revision:2,format:'png',sha256:'a'.repeat(64),size_bytes:100,meeting_id:null,created_at:'2026-01-01T00:00:00.000Z',expires_at:'2099-01-01T00:00:00.000Z',reviewed_at:'2026-01-01T00:01:00.000Z',usage_id:3,points:4,balance_points:96};
test('native DTO keeps fixed owner/meeting/hash status and rejects untrusted output or input media policy',()=>{
 const clean=p.normalizeReview({...proof,url:'https://fixture.invalid/',payload:'secret'},2,null);
 assert.equal(clean.id,10);assert.equal(clean.url,undefined);assert.equal(clean.payload,undefined);
 assert.throws(()=>p.normalizeReview(proof,3,null));assert.throws(()=>p.normalizeReview(proof,2,9));
 assert.throws(()=>p.assertSaveReview({...clean,status:'pending'},clean.sha256));
 assert.throws(()=>p.assertSaveReview({...clean,operation:'vision_input',direction:'input'},clean.sha256));
 assert.throws(()=>p.assertSaveReview(clean,'b'.repeat(64)));assert.equal(p.assertSaveReview(clean,clean.sha256),'image');
 const cfg=p.normalizePolicy({image:{ready:true,enabled:true,model:'kaka-image',provider:'doubao',upstream_model:'fixture-image',binding_version:'c'.repeat(64),format:'png',reason:'ready'},audio:{ready:false,enabled:false,model:'kaka-voice',provider:null,upstream_model:null,binding_version:null,format:'wav'},video:{ready:false,enabled:false,model:'kaka-video',format:null}});
 assert.equal(cfg.image.ready,true);assert.equal(cfg.video.ready,false);assert.throws(()=>p.normalizePolicy({...cfg,video:{...cfg.video,ready:true}}));
});
test('native generated response has no raw URL and stable request metadata exact',()=>{
 const cfg={ready:true,model:'kaka-image',binding_version:'c'.repeat(64)};
 const body={prompt:'A shape',model:'kaka-image',request_id:crypto.randomUUID(),confirmed_org_review:true,expected_binding_version:cfg.binding_version};
 assert.deepEqual(p.generationBody(body,'image',cfg),body);
 assert.throws(()=>p.generationBody({...body,url:'https://fixture.invalid'},'image',cfg));assert.throws(()=>p.generationBody({...body,confirmed_org_review:false},'image',cfg));assert.throws(()=>p.generationBody(body,'video',cfg));
 const receipt=p.normalizeGeneration({review:proof,status:'approved_review',points:4,balance_points:96,usage_id:3,model:'kaka-image',url:'https://fixture.invalid'},2,null);
 assert.equal(receipt.url,undefined);assert.equal(receipt.review.id,10);
});
