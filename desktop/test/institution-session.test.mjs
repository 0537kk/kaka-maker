import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import {sessionFailure as rendererSessionFailure} from '../src/session-access.mjs';
const require=createRequire(import.meta.url),{sessionFailure:nativeSessionFailure}=require('../electron/session-policy.cjs');
test('institution service date 403 invalidates existing session in both native IPC and renderer, not seat/permission/target validation',()=>{
 for(const failure of [nativeSessionFailure,rendererSessionFailure]){
  for(const code of ['org_service_not_started','org_service_expired','org_service_window_invalid']){
   assert.equal(failure({status:403,error:{code}},'/api/org/cloud/works'),true);
   assert.equal(failure({status:400,error:{code}},'/api/admin/orgs'),false);
   assert.equal(failure({status:403,error:{code}},'/api/auth/login'),false);
  }
  assert.equal(failure({status:403,error:{code:'forbidden'}},'/api/org/cloud/works'),false);
  assert.equal(failure({status:409,error:{code:'seat_limit_reached'}},'/api/org/accounts'),false);
 }
});
