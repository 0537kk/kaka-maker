import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import {sessionFailure as rendererSessionFailure,accountSessionMessage} from '../src/session-access.mjs';
const require=createRequire(import.meta.url),{sessionFailure:nativeSessionFailure}=require('../electron/session-policy.cjs');
test('account expiry 403 clears verified sessions without treating ordinary management validation as revocation',()=>{
 for(const failure of [nativeSessionFailure,rendererSessionFailure]){
  for(const code of ['account_expired','account_expiry_invalid']){
   assert.equal(failure({status:403,error:{code}},'/api/org/cloud/works'),true);
   assert.equal(failure({status:400,error:{code}},'/api/admin/users'),false);
   assert.equal(failure({status:403,error:{code}},'/api/auth/login'),false);
  }
  assert.equal(failure({status:409,error:{code:'last_permanent_admin'}},'/api/admin/users'),false);
  assert.equal(failure({status:403,error:{code:'forbidden'}},'/api/org/cloud/works'),false);
 }
 assert.match(accountSessionMessage({code:'account_expired',message:'mock'}),/到期/);
 assert.match(accountSessionMessage({code:'account_expiry_invalid',message:'mock'}),/有效期/);
 assert.equal(accountSessionMessage({message:'mock'}),'mock');
});
