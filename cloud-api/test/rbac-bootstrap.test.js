import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {openDb,row} from '../src/db.js';
import {verifyPassword} from '../src/auth.js';
import {prepareInitialUsers} from '../src/bootstrap.js';

test('生产空库不生成演示账号，须明确提供首位总管理员并不回显密码', t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'academy-bootstrap-'));
 const db=openDb(path.join(dir,'test.sqlite'));t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true})});
 const env={NODE_ENV:'production'};
 assert.throws(()=>prepareInitialUsers(db,path.join(dir,'cloud'),{env}),/KAKA_BOOTSTRAP_ADMIN/);
 assert.equal(row(db,'SELECT COUNT(*) n FROM users').n,0);
 assert.throws(()=>prepareInitialUsers(db,path.join(dir,'cloud'),{env:{...env,KAKA_BOOTSTRAP_ADMIN_PHONE:'13955559999',KAKA_BOOTSTRAP_ADMIN_PASSWORD:'123456'}}),/密码/);
 const password='Explicit-Test-7843!Only';
 const result=prepareInitialUsers(db,path.join(dir,'cloud'),{env:{...env,KAKA_BOOTSTRAP_ADMIN_PHONE:'13955559999',KAKA_BOOTSTRAP_ADMIN_PASSWORD:password}});
 assert.equal(result.bootstrapped,true);assert.equal(JSON.stringify(result).includes(password),false);
 const u=row(db,'SELECT * FROM users');assert.equal(u.role,'platform_admin');assert.equal(u.org_id,null);assert.equal(verifyPassword(password,u.password_hash),true);
 assert.equal(row(db,'SELECT COUNT(*) n FROM orgs').n,0);
 assert.equal(prepareInitialUsers(db,path.join(dir,'cloud'),{env}).bootstrapped,false);
 assert.equal(row(db,'SELECT COUNT(*) n FROM users').n,1);
});
