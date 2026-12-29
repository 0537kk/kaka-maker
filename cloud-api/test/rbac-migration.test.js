import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, insertRow, row } from '../src/db.js';

function temp(t) {const d=fs.mkdtempSync(path.join(os.tmpdir(),'academy-rbac-migration-')); t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return path.join(d,'test.sqlite')}
test('旧库原位升级、审计与交接列存在，重复启动不修改业务数据',t=>{
 const f=temp(t), db=new DatabaseSync(f);
 db.exec('CREATE TABLE handoffs (id INTEGER PRIMARY KEY, token TEXT UNIQUE, user_id INTEGER, meeting_id INTEGER, expires_at TEXT, used INTEGER DEFAULT 0, created_at TEXT)');
 db.close();
 let upgraded=openDb(f);
 const id=insertRow(upgraded,'orgs',{name:'Existing'});
 assert.ok(row(upgraded,"SELECT name FROM sqlite_master WHERE type='table' AND name='permission_audit_logs'"));
 assert.ok(upgraded.prepare('PRAGMA table_info(handoffs)').all().some(x=>x.name==='issued_by'));
 const ver=row(upgraded,'PRAGMA user_version').user_version; assert.ok(ver>=1);
 upgraded.close(); upgraded=openDb(f);
 assert.equal(row(upgraded,'SELECT name FROM orgs WHERE id=?',[id]).name,'Existing');
 assert.equal(row(upgraded,'PRAGMA user_version').user_version,ver);upgraded.close();
});
test('旧库中跨机构成员关系迁移拒绝且保持原记录、版本',t=>{
 const f=temp(t);let db=openDb(f);
 const a=insertRow(db,'orgs',{name:'A'}), b=insertRow(db,'orgs',{name:'B'});
 const student=insertRow(db,'users',{name:'S',phone:'13900000001',password_hash:'test',role:'student',org_id:b});
 const c=insertRow(db,'classes',{org_id:a,name:'wrong'});
 insertRow(db,'class_members',{class_id:c,user_id:student});
 db.exec('PRAGMA user_version = 0'); db.close();
 assert.throws(()=>openDb(f),/class_members|integrity|RBAC/i);
 db=new DatabaseSync(f); assert.equal(row(db,'SELECT COUNT(*) n FROM class_members').n,1);assert.equal(row(db,'PRAGMA user_version').user_version,0);db.close();
});
