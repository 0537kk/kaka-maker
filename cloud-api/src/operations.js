// Minimal local operational signals: no provider calls, migrations, write probes,
// detailed failures, request identifiers, URLs, or persisted metrics.
import fs from 'node:fs';
import path from 'node:path';
import {CURRENT_SCHEMA_VERSION} from './db.js';

const unavailable='unavailable';
const fileReadable=(filename)=>{
  try{if(!fs.statSync(filename).isFile())return false;fs.accessSync(filename,fs.constants.R_OK);return true;}catch{return false;}
};
const directoryUsable=(dirname)=>{
  try{if(!fs.statSync(dirname).isDirectory())return false;fs.accessSync(dirname,fs.constants.R_OK|fs.constants.W_OK|fs.constants.X_OK);return true;}catch{return false;}
};
export function readinessSnapshot({db,cloudDir,adminWebDir}){
  const checks={database:unavailable,schema:unavailable,cloud_storage:unavailable,admin_web:unavailable};
  let schema_version=null;
  try{
    if(db.prepare('SELECT 1 AS ok').get()?.ok===1)checks.database='ok';
    const version=db.prepare('PRAGMA user_version').get()?.user_version;
    if(Number.isSafeInteger(version)){
      schema_version=version;checks.schema=version===CURRENT_SCHEMA_VERSION?'ok':'mismatch';
    }
  }catch{/* No error details or recovery attempts in a probe. */}
  if(directoryUsable(cloudDir))checks.cloud_storage='ok';
  if(fileReadable(path.join(adminWebDir,'index.html')))checks.admin_web='ok';
  return {ready:Object.values(checks).every(value=>value==='ok'),schema_version,checks};
}
export function operationsMonitor({db,cloudDir,adminWebDir,version}){
  const counts={total:0,success:0,redirect:0,client_error:0,server_error:0,other:0};
  function record(statusCode){
    const key=statusCode>=200&&statusCode<300?'success':statusCode>=300&&statusCode<400?'redirect':
      statusCode>=400&&statusCode<500?'client_error':statusCode>=500&&statusCode<600?'server_error':'other';
    counts[key]++;counts.total++;
  }
  function readiness(){return readinessSnapshot({db,cloudDir,adminWebDir});}
  function status(){
    return {...readiness(),service:'kaka-cloud',version,uptime_seconds:Math.max(0,Math.floor(process.uptime())),
      checked_at:new Date().toISOString(),requests:{...counts}};
  }
  return {record,readiness,status};
}
