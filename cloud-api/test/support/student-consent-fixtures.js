// Only synthetic local test databases. Never imported by production code or
// the demo seed. Existing mock-provider tests must opt in explicitly here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {row,rows,insertRow} from '../../src/db.js';
import {changeStudentConsent} from '../../src/student-protection.js';
export function grantSyntheticStudentConsents(db,studentIds=null,scopes=['external_ai','media_upload','public_share']){
 const main=rows(db,'PRAGMA database_list').find(x=>x.name==='main')?.file;
 const resolved=main&&fs.realpathSync(main),roots=[os.tmpdir(),'/tmp'].filter(x=>fs.existsSync(x)).map(x=>fs.realpathSync(x));
 if(main!==''&&(!resolved||!roots.some(root=>resolved.startsWith(root+path.sep))))throw new Error('Synthetic consent fixtures require an isolated temporary SQLite database');
 const students=studentIds===null?rows(db,"SELECT id,org_id FROM users WHERE role='student' AND status='active'"):studentIds.map(id=>row(db,"SELECT id,org_id FROM users WHERE id=? AND role='student' AND status='active'",[id]));
 for(const s of students){
  if(!s)throw new Error('Synthetic student missing');
  let actor=row(db,"SELECT * FROM users WHERE role='org_admin' AND org_id=? AND status='active' ORDER BY id LIMIT 1",[s.org_id]);
  if(!actor){const id=insertRow(db,'users',{org_id:s.org_id,role:'org_admin',status:'active',name:'Synthetic consent fixture administrator',phone:'fixture-consent-admin-'+s.org_id,password_hash:'synthetic-fixture-only'});actor=row(db,'SELECT * FROM users WHERE id=?',[id]);}
  for(const scope of scopes)changeStudentConsent(db,{user:actor,query:{}},s.id,{scope,granted:true,confirm:true,institution_authorization_confirmed:true});
 }
}
