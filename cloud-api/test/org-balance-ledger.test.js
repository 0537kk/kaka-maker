// Regression: a stale institution-profile form must never overwrite financial
// balance after recharge, AI use or refund hold; creation grants use the ledger.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {openDb,insertRow,row,rows,tx,addPoints} from '../src/db.js';
import {buildApp} from '../src/app.js';
import {hashPassword,signToken} from '../src/auth.js';
test('机构档案禁止改写积分；新机构初始发放与余额原子记账',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-org-ledger-')),db=openDb(path.join(dir,'db.sqlite'));
 const uid=insertRow(db,'users',{name:'Synthetic platform',phone:'13999845001',role:'platform_admin',status:'active',password_hash:hashPassword(crypto.randomBytes(16).toString('hex'))});
 const token=signToken(row(db,'SELECT * FROM users WHERE id=?',[uid])),app=await buildApp({db,cloudDir:path.join(dir,'cloud')});
 t.after(async()=>{await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true});});
 const call=(method,url,payload)=>app.inject({method,url,payload,headers:{authorization:'Bearer '+token}});
 const orgRes=await call('POST','/api/admin/orgs',{name:'Synthetic ledger org',code:'LEDGER-SYN',balance_points:1000});assert.equal(orgRes.statusCode,201,orgRes.body);
 const org=orgRes.json().data;assert.equal(org.balance_points,1000);
 const entries=()=>rows(db,'SELECT * FROM point_ledger WHERE org_id=? ORDER BY id',[org.id]);
 assert.deepEqual(entries().map(e=>[e.kind,e.points,e.balance_after,e.ref_type,e.ref_id]),[['initial_grant',1000,1000,'org',org.id]]);
 tx(db,()=>addPoints(db,org.id,{kind:'refund_hold',points:-600,note:'synthetic',refType:'refund',refId:99}));
 assert.equal(row(db,'SELECT balance_points FROM orgs WHERE id=?',[org.id]).balance_points,400);
 for(const method of ['PUT','PATCH']){
  const attempted=await call(method,'/api/admin/orgs/'+org.id,{name:'Stale profile',balance_points:1000});assert.equal(attempted.statusCode,400,attempted.body);assert.equal(attempted.json().error.code,'balance_read_only');
  assert.equal(row(db,'SELECT name,balance_points FROM orgs WHERE id=?',[org.id]).balance_points,400);
 }
 const valid=await call('PUT','/api/admin/orgs/'+org.id,{name:'Updated profile',contract_end:'2027-12-31'});assert.equal(valid.statusCode,200,valid.body);assert.equal(valid.json().data.balance_points,400);
 assert.deepEqual(entries().map(e=>[e.kind,e.points]),[['initial_grant',1000],['refund_hold',-600]]);
 for(const [i,v] of [-1,1.1,Number.MAX_SAFE_INTEGER+1,'99',true,null].entries()){
  const denied=await call('POST','/api/admin/orgs',{name:'Invalid initial balance',code:'INVALID-L-'+i,balance_points:v});assert.equal(denied.statusCode,400,denied.body);
  assert.equal(row(db,'SELECT COUNT(*) n FROM orgs WHERE code=?',['INVALID-L-'+i]).n,0);
 }
 const noGrant=await call('POST','/api/admin/orgs',{name:'Zero balance',code:'ZERO-L'});assert.equal(noGrant.statusCode,201,noGrant.body);assert.equal(noGrant.json().data.balance_points,0);
 assert.equal(row(db,'SELECT COUNT(*) n FROM point_ledger WHERE org_id=?',[noGrant.json().data.id]).n,0);
});
