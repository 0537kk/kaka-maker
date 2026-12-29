import test from 'node:test';import assert from 'node:assert/strict';
import {authStage,secureAuthOrigin,factorPayload,mfaStatus,enrollmentData,recoveryCodes} from '../src/pages/account-security-policy.js';
import {api,auth} from '../src/api.js';
test('explicit restricted stages must agree with both flags; ordinary legacy token-only reply still requires me',()=>{
 assert.equal(authStage({token:'normal'}).stage,'authenticated');
 assert.equal(authStage({token:'temp',auth_stage:'mfa_required',requires_mfa:true,requires_password_change:false,expires_in:600}).stage,'mfa');
 assert.equal(authStage({token:'temp',auth_stage:'password_change_required',requires_mfa:false,requires_password_change:true,expires_in:600}).stage,'password');
 for(const x of [{token:'temp',requires_mfa:true},{token:'temp',auth_stage:'authenticated',requires_mfa:true,requires_password_change:false},{token:'temp',auth_stage:'mfa_required',requires_mfa:true,requires_password_change:true,expires_in:600},{token:'temp',auth_stage:'unknown'},{token:'temp',auth_stage:'password_change_required',requires_mfa:false,requires_password_change:true,expires_in:601}])assert.throws(()=>authStage(x));
 assert.equal(secureAuthOrigin('https://example.invalid/admin'),true);assert.equal(secureAuthOrigin('http://localhost:8787/admin'),true);assert.equal(secureAuthOrigin('http://192.0.2.1/admin'),false);assert.equal(secureAuthOrigin('http://localhost.example.invalid/'),false);
});
test('security response validators allow only real, bounded MFA factors, status, manual enrollment and recovery codes',()=>{
 assert.deepEqual(factorPayload('totp','123456'),{type:'totp',code:'123456'});assert.deepEqual(factorPayload('recovery','abcd-efgh-ijkl-mnop'),{type:'recovery',code:'ABCD-EFGH-IJKL-MNOP'});
 for(const x of ['12345','1234567','1e1234','token'])assert.throws(()=>factorPayload('totp',x));assert.throws(()=>factorPayload('totp','ABCD-EFGH-IJKL-MNOP'));
 const data={available:true,enabled:true,recovery_codes_remaining:8,pending_enrollment:false,enrollment_expires_at:null};assert.deepEqual(mfaStatus({...data,private_field:'x'}),data);assert.throws(()=>mfaStatus({...data,recovery_codes_remaining:99}));
 const expiry=new Date(Date.now()+300000).toISOString(),secret='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
 const valid={enrollment_id:'A'.repeat(43),secret_base32:secret,otpauth_uri:'otpauth://totp/Fixture?secret='+secret,expires_at:expiry};
 assert.deepEqual(enrollmentData({...valid,secret_token:'x'}),{enrollment_id:valid.enrollment_id,secret_base32:secret,expires_at:expiry});assert.throws(()=>enrollmentData({...valid,secret_base32:'malformed'}));
 const codes=['ABCD-EFGH-IJKL-MNOP','BBCD-EFGH-IJKL-MNOP','CBCD-EFGH-IJKL-MNOP','DBCD-EFGH-IJKL-MNOP','EBCD-EFGH-IJKL-MNOP','FBCD-EFGH-IJKL-MNOP','GBCD-EFGH-IJKL-MNOP','HBCD-EFGH-IJKL-MNOP'];
 assert.deepEqual(recoveryCodes(codes),codes);assert.throws(()=>recoveryCodes([...codes.slice(0,7),codes[0]]));
});
test('old authenticated 401 cannot erase a newer token; fresh factor error keeps same token, genuine session revoked clears it',async()=>{
 const previous=[globalThis.fetch,globalThis.localStorage,globalThis.window],store=new Map();let events=0,resolve,called=0;
 globalThis.localStorage={getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};globalThis.window={location:{href:'https://fixture.invalid/'},dispatchEvent:()=>events++};
 try{
   auth.set('old-token');globalThis.fetch=()=>{called++;return new Promise(r=>resolve=r);};
   const pending=api('/org/home');auth.set('new-token');resolve(Response.json({error:{code:'session_revoked',message:'old'}},{status:401}));await assert.rejects(()=>pending);assert.equal(auth.token,'new-token');assert.equal(events,0);
   globalThis.fetch=async()=>Response.json({error:{code:'mfa_verification_failed',message:'wrong'}},{status:401});await assert.rejects(()=>api('/auth/password/change',{method:'POST',expectedToken:'new-token',body:{}}),e=>e.code==='mfa_verification_failed');assert.equal(auth.token,'new-token');
   globalThis.fetch=async()=>Response.json({error:{code:'session_revoked',message:'real'}},{status:401});await assert.rejects(()=>api('/auth/password/change',{method:'POST',expectedToken:'new-token',body:{}}),e=>e.code==='session_revoked');assert.equal(auth.token,'');assert.equal(events,1);
   globalThis.window.location.href='http://example.invalid/';globalThis.fetch=()=>{called++;throw Error('must not transmit');};await assert.rejects(()=>api('/auth/login',{method:'POST',temporaryToken:'',body:{account:'a',password:'b'}}),e=>e.code==='auth_https_required');assert.equal(called,1);
 }finally{[globalThis.fetch,globalThis.localStorage,globalThis.window]=previous;}
});
