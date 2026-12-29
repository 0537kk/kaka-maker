import test from 'node:test';
import assert from 'node:assert/strict';
import {parseServiceDate,parseSeatCapacity,serviceWindowPayload,changedServiceWindow,changedSeatCapacity,seatUsage,serviceWindowView,institutionOperationError} from '../src/pages/institution-entitlements.js';
test('service dates are exact calendar dates, optional independent bounds, inclusive and ordered without local timezone conversion',()=>{
 assert.equal(parseServiceDate('2028-02-29'), '2028-02-29');
 assert.equal(parseServiceDate('0001-01-01'), '0001-01-01');
 assert.equal(parseServiceDate('9999-12-31'), '9999-12-31');
 for(const input of [null,undefined,''])assert.equal(parseServiceDate(input),null);
 for(const input of ['2027-02-29','2026-04-31','2026-13-01','2026-00-01','2026-01-00','2026-1-01','2026-01-01T00:00:00Z',' 2026-01-01','0000-01-01',' ','2026-02-29 '])assert.throws(()=>parseServiceDate(input),undefined,input);
 assert.deepEqual(serviceWindowPayload({contract_start:'2026-12-30',contract_end:'2026-12-30'}),{contract_start:'2026-12-30',contract_end:'2026-12-30'});
 assert.deepEqual(serviceWindowPayload({contract_start:'',contract_end:'2026-12-30'}),{contract_start:null,contract_end:'2026-12-30'});
 assert.throws(()=>serviceWindowPayload({contract_start:'2026-12-31',contract_end:'2026-12-30'}),/结束日期/);
});
test('explicit zero means no seat, reject ambiguous/malformed capacity and only show verified server usage',()=>{
 for(const x of [0,'0','12',12])assert.equal(parseSeatCapacity(x),Number(x));
 for(const x of [null,undefined,'',-1,'-1','1.5','1e3',' ',true,Infinity,Number.MAX_SAFE_INTEGER+1])assert.throws(()=>parseSeatCapacity(x),undefined,String(x));
 const entitlements={teacher:{capacity:0,used:0,remaining:0,over_capacity:false},student:{capacity:2,used:4,remaining:0,over_capacity:true}};
 const teacher=seatUsage(entitlements,'teacher'),student=seatUsage(entitlements,'student');
 assert.equal(teacher.known,true);assert.match(teacher.hint,/无席位/);assert.equal(teacher.value,0);assert.match(student.hint,/历史超额 2/);assert.match(student.hint,/可新增 0/);assert.equal(student.value,4);
 const invalid=seatUsage({teacher:{capacity:null,used:3,remaining:0,over_capacity:true}},'teacher');assert.equal(invalid.value,3);assert.match(invalid.hint,/配置异常/);
 for(const bad of [null,{}, {teacher:{capacity:2,used:4,remaining:2,over_capacity:false}}, {teacher:{capacity:3,used:'1',remaining:2,over_capacity:false}}]){
   const v=seatUsage(bad,'teacher');assert.equal(v.known,false);assert.equal(v.value,'—');assert.doesNotMatch(v.hint,/可新增 0/);
 }
});
test('authoritative service state not guessed from clock, malformed and unknown explicit; denial reason meaningful',()=>{
 assert.deepEqual(serviceWindowView({contract_start:null,contract_end:'2027-01-01',contract_state:'expired'}),{period:'不限开始 ～ 2027-01-01（含结束日，北京时间）',state:'expired',label:'服务期限已结束',tone:'red'});
 assert.equal(serviceWindowView({contract_start:'bad',contract_end:null,contract_state:'unavailable'}).label,'服务日期配置异常');
 assert.equal(serviceWindowView({contract_start:'2026-12-01',contract_end:'2027-01-01'}).label,'服务状态未核对');
 assert.match(institutionOperationError({status:409,code:'seat_limit_reached',message:'raw'}),/席位/);
 assert.match(institutionOperationError({status:409,code:'seat_capacity_below_usage'}),/已启用/);
 assert.match(institutionOperationError({status:403,code:'org_service_expired'}),/续期/);
 assert.equal(institutionOperationError({message:'其他业务错误'}),'其他业务错误');
});

test('editing sends only explicitly changed dates/capacity; untouched old overage and bad capacity are not silently rewritten',()=>{
 const old={contract_start:'2026-12-01',contract_end:'2026-12-30',seats_teacher:0,seats_student:2};
 assert.deepEqual(changedServiceWindow({...old,contract_end:'2027-12-30'},old),{contract_end:'2027-12-30'});
 assert.deepEqual(changedSeatCapacity({...old,seats_teacher:'0',seats_student:'2'},old),{});
 assert.deepEqual(changedSeatCapacity({...old,seats_teacher:'3'},old),{seats_teacher:3});
 assert.deepEqual(changedSeatCapacity({seats_teacher:'legacy-bad',seats_student:'2'},{seats_teacher:'legacy-bad',seats_student:2}),{});
 assert.throws(()=>changedSeatCapacity({seats_teacher:'legacy-bad',seats_student:2}),/非负/);
});

test('admin 403 service session revocation happens on protected API, preserves expiry explanation; ordinary seat/permission errors do not log out',async()=>{
 const {api,auth}=await import('../src/api.js');
 const oldFetch=globalThis.fetch,oldStorage=globalThis.localStorage,oldWindow=globalThis.window;
 const values=new Map();let notifications=0;
 globalThis.localStorage={getItem:k=>values.get(k)||null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
 globalThis.window={dispatchEvent:e=>{if(e.type==='kaka:unauthorized')notifications++;}};
 try{
  for(const [code,part] of [['org_service_not_started','尚未开始'],['org_service_expired','续期'],['org_service_window_invalid','日期配置无效']]){
   auth.set('synthetic-token');
   globalThis.fetch=async()=>new Response(JSON.stringify({error:{code,message:'服务端原消息'}}),{status:403,headers:{'content-type':'application/json'}});
   await assert.rejects(()=>api('/org/home'),e=>e.code===code&&e.message.includes(part));assert.equal(auth.token,'');assert.match(auth.notice,new RegExp(part));
  }
  assert.equal(notifications,3);
  for(const [status,code] of [[403,'forbidden'],[409,'seat_limit_reached'],[400,'org_service_window_invalid']]){
   auth.set('synthetic-token');globalThis.fetch=async()=>new Response(JSON.stringify({error:{code,message:'合成错误'}}),{status,headers:{'content-type':'application/json'}});
   await assert.rejects(()=>api('/admin/orgs'),e=>e.code===code);assert.equal(auth.token,'synthetic-token');
  }
  assert.equal(notifications,3);
 }finally{globalThis.fetch=oldFetch;globalThis.localStorage=oldStorage;globalThis.window=oldWindow;}
});
