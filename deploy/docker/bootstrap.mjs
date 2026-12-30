// One-shot offline creation of a production first administrator. Never
// initializes an existing DB, rewrites a DB, or starts a listener.
import fs from 'node:fs';
import path from 'node:path';
import {checkProductionConfig} from '../../cloud-api/scripts/production-check.mjs';
import {assertAuthConfig} from '../../cloud-api/src/auth.js';
import {trustedProxyConfig} from '../../cloud-api/src/ops-config.js';
const confirmation='I_CONFIRM_NEW_EMPTY_DATABASE';
const dir=process.env.KAKA_DATA_DIR,marker='.docker-volume-owner',lockName='.docker-bootstrap.lock';
let lock=null,lockPath=null,db=null;
function assertFresh(ownedLock=false){
 const result=checkProductionConfig({allowInitialBootstrap:true});
 if(!result.ok)throw Error('Production bootstrap preflight failed: '+JSON.stringify(result.checks.filter(x=>x.status==='error').map(x=>x.code)));
 if(path.resolve(process.env.KAKA_DB||path.join(dir,'kaka.sqlite'))!==path.join(dir,'kaka.sqlite'))throw Error('Bootstrap may only create the default DB inside its fresh data volume');
 for(const ent of fs.readdirSync(dir,{withFileTypes:true})){
  if(ent.name===marker&&ent.isFile())continue;
  if(ownedLock&&ent.name===lockName&&ent.isFile())continue;
  if(ent.name==='cloud'&&ent.isDirectory()&&fs.readdirSync(path.join(dir,'cloud')).length===0)continue;
  throw Error('Data directory is not empty; do not initialize over historical data');
 }
}
try{
 if(process.env.KAKA_DOCKER_BOOTSTRAP_CONFIRM!==confirmation)throw Error('Explicit fresh-volume bootstrap confirmation is required');
 assertAuthConfig();trustedProxyConfig();
 assertFresh();
 lockPath=path.join(dir,lockName);
 lock=fs.openSync(lockPath,'wx',0o600);
 assertFresh(true);
 const {openDb,CLOUD_DIR}=await import('../../cloud-api/src/db.js');
 const {prepareInitialUsers}=await import('../../cloud-api/src/bootstrap.js');
 db=openDb();
 const result=prepareInitialUsers(db,CLOUD_DIR);
 if(!result.bootstrapped)throw Error('First administrator was not created; do not repeat initialization on existing data');
 console.log(JSON.stringify({ok:true,bootstrapped:true,requires_password_change:true,listener_started:false}));
}catch(e){console.error('Bootstrap refused: '+e.message);process.exitCode=1;}
finally{
 db?.close();
 if(lock!==null){fs.closeSync(lock);fs.unlinkSync(lockPath);}
}
