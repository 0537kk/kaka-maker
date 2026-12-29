#!/usr/bin/env node
// No real accounts, credentials, external links, SMS, payment or refund actions.
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import {spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
const here=path.dirname(fileURLToPath(import.meta.url)),root=path.resolve(here,'..');
if(process.argv.slice(2).join(' ')!=='--synthetic-only'){process.stderr.write('明确使用 --synthetic-only，仅执行本地合成协议验证。\n');process.exit(2);}
const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'kaka-commercial-acceptance-'))),random=()=>crypto.randomBytes(48).toString('hex');
const files=['sms-security','wechat-pay-protocol','wechat-refund-protocol','payment-business','refund-business','guardian-notices','guardian-academic-commercial'].map(n=>path.join(root,'test',n+'.test.js'));
try{
 const env={PATH:process.env.PATH||'',HOME:tmp,USERPROFILE:tmp,TMPDIR:tmp,TEMP:tmp,TMP:tmp,NODE_ENV:'test',KAKA_DATA_DIR:tmp,KAKA_DB:path.join(tmp,'fixture.sqlite'),KAKA_JWT_SECRET:random(),KAKA_AI_ENC_KEY:random(),KAKA_GUARDIAN_RATE_SECRET:random(),KAKA_GUARDIAN_ENABLED:'false',KAKA_SMS_MODE:'disabled',KAKA_PAYMENT_MODE:'disabled'};
 if(process.platform==='win32')for(const k of ['SystemRoot','WINDIR','ComSpec'])if(process.env[k])env[k]=process.env[k];
 const r=spawnSync(process.execPath,['--import',path.join(here,'commercial-offline-test-guard.mjs'),'--test',...files],{cwd:root,env,encoding:'utf8',timeout:180000,maxBuffer:8*1024*1024});
 const number=k=>{const m=[...String(r.stdout||'').matchAll(new RegExp('^# '+k+' (\\d+)$','gm'))].at(-1);return m?Number(m[1]):null;};
 const tests=number('tests'),passed=number('pass'),failed=number('fail'),skipped=number('skipped'),ok=r.status===0&&Number.isSafeInteger(tests)&&tests>0&&passed===tests&&failed===0&&skipped===0;
 process.stdout.write(JSON.stringify({ok,mode:'synthetic_only',tests,passed,failed,skipped,external_verification:'not_performed',wechat_subscription:'not_connected'})+'\n');if(!ok)process.exitCode=1;
}finally{fs.rmSync(tmp,{recursive:true,force:true});}
