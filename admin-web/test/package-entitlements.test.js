import test from 'node:test';import assert from 'node:assert/strict';
import {beijingToday,previewPackageRenewal,packageDateState,allowedModelsValue,allowedModelsPatch,packageAccountPatch,stableOrderAttempt} from '../src/pages/package-entitlements.js';
test('Beijing renewal extends from latest valid unexpired day or today, clamps Gregorian month end and rejects malformed legacy dates',()=>{
 assert.equal(beijingToday(new Date('2026-12-31T16:00:00Z')),'2027-01-01');
 assert.equal(previewPackageRenewal('2028-01-31',1,'2027-12-31'),'2028-02-29');
 assert.equal(previewPackageRenewal('2027-01-31',1,'2027-01-01'),'2027-02-28');
 assert.equal(previewPackageRenewal('2026-12-31',1,'2027-01-31'),'2027-02-28');
 assert.equal(previewPackageRenewal(null,1,'2027-01-31'),'2027-02-28');
 for(const bad of ['2027-02-30','old date','2027-01-01T00:00:00Z'])assert.throws(()=>previewPackageRenewal(bad,1,'2027-01-31'));
 for(const n of [0,1.5,37,'1'])assert.throws(()=>previewPackageRenewal(null,n,'2027-01-31'));
 assert.equal(packageDateState('2027-01-31','2027-01-31').state,'active');assert.equal(packageDateState('2027-01-31','2027-02-01').state,'expired');assert.equal(packageDateState('bad','2027-02-01').state,'invalid');
});
test('explicit allowed model policy distinguishes inherited null vs zero paid slots, rejects text/unknown and does not reinterpret old prose',()=>{
 const catalog=['kaka-chat','kaka-code','kaka-vision'];
 assert.deepEqual(allowedModelsValue(null,catalog),null);assert.deepEqual(allowedModelsValue([],catalog),[]);
 assert.deepEqual(allowedModelsValue(['kaka-code','kaka-chat'],catalog),['kaka-code','kaka-chat']);
 for(const x of ['kaka-chat','["kaka-code"]',['upstream/model'],['kaka-chat','kaka-chat'],['kaka-local']])assert.throws(()=>allowedModelsValue(x,catalog));
 assert.deepEqual(allowedModelsPatch(null,{allowed_models:null},catalog),{});
 assert.deepEqual(allowedModelsPatch([],null,catalog),{allowed_models:[]});
 assert.deepEqual(allowedModelsPatch(null,{allowed_models:[]},catalog),{allowed_models:null});
});
test('direct package association/administrative correction patches only changed fields, not account login validity',()=>{
 const old={package_id:9,package_expire_at:'2027-01-31',account_expires_at:'2028-01-01T00:00:00.000Z',valid_until:'2028-12-31'};
 assert.deepEqual(packageAccountPatch({package_id:'9',package_expire_at:'2027-01-31'},old),{});
 assert.deepEqual(packageAccountPatch({package_id:'9',package_expire_at:'2027-02-28'},old),{package_expire_at:'2027-02-28'});
 assert.deepEqual(packageAccountPatch({package_id:'',package_expire_at:''},old),{package_id:null,package_expire_at:null});
 assert.deepEqual(packageAccountPatch({package_id:'9',package_expire_at:'broken'},{...old,package_expire_at:'broken'}),{});
 assert.throws(()=>packageAccountPatch({package_id:'9',package_expire_at:'2027-02-31'},old));
});
test('new order duplicate retry retains exact request id; changed order payload requires a new request id',()=>{
 let n=0;const nonce=()=>('mock_request_'+(++n).toString().padStart(20,'0'));
 const a=stableOrderAttempt(null,{student_id:8,kind:'package',months:1},nonce);
 const again=stableOrderAttempt(a,{months:1,kind:'package',student_id:8},nonce);
 assert.equal(a.request_id,again.request_id);assert.equal(n,1);
 const next=stableOrderAttempt(a,{student_id:8,kind:'booster',months:1},nonce);
 assert.notEqual(next.request_id,a.request_id);assert.equal(n,2);
});
