#!/usr/bin/env node
// Synthetic org manager + protected student; actual web grant/revoke and loopback mock model.
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import http from 'node:http';
import {createRequire} from 'node:module';
const {chromium}=createRequire(import.meta.url)('../admin-web/node_modules/playwright-core');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-protection-ui-'));
Object.assign(process.env,{NODE_ENV:'test',KAKA_DATA_DIR:dir,KAKA_DB:path.join(dir,'test.sqlite'),KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex'),KAKA_AI_ENC_KEY:crypto.randomBytes(32).toString('hex')});
let app,db,browser,upstream;const requests=[];
try{
 const {openDb,insertRow,row}=await import('../cloud-api/src/db.js'),{hashPassword,signToken}=await import('../cloud-api/src/auth.js'),{buildApp}=await import('../cloud-api/src/app.js'),{saveProviderConfig}=await import('../cloud-api/src/ai-provider.js');
 db=openDb(process.env.KAKA_DB);
 const org=insertRow(db,'orgs',{name:'Synthetic safety school',code:'SAFE-UI',balance_points:1000}),foreign=insertRow(db,'orgs',{name:'Other school',code:'SAFE-OTHER',balance_points:1000});
 const account=(phone,name,role,org_id)=>{const id=insertRow(db,'users',{name,phone,role,org_id,status:'active',password_hash:hashPassword(crypto.randomBytes(16).toString('hex'))});return {id,token:signToken(row(db,'SELECT * FROM users WHERE id=?',[id]))};};
 const manager=account('13999840701','Synthetic manager','org_admin',org),student=account('13999840702','Synthetic child','student',org),other=account('13999840703','Other manager','org_admin',foreign);
 const key='synthetic-'+crypto.randomBytes(20).toString('hex');
 upstream=http.createServer(async(req,res)=>{const chunks=[];for await(const chunk of req)chunks.push(chunk);requests.push({path:req.url,body:JSON.parse(Buffer.concat(chunks).toString()),authorized:req.headers.authorization==='Bearer '+key});res.setHeader('content-type','application/json');if(req.headers.authorization!=='Bearer '+key||req.url!=='/chat/completions'){res.statusCode=400;res.end('{}');return;}res.end(JSON.stringify({id:'synthetic-ai',model:'deepseek-chat',choices:[{message:{role:'assistant',content:'Synthetic safe response'},finish_reason:'stop'}],usage:{prompt_tokens:1000,completion_tokens:1000,total_tokens:2000}}));});
 await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
 saveProviderConfig(db,{provider:'deepseek',base_url:'http://127.0.0.1:'+upstream.address().port,api_key:key,upstream_model:'deepseek-chat',enabled:true,default_model:'kaka-chat'});
 app=await buildApp({db,cloudDir:path.join(dir,'cloud')});const base=await app.listen({port:0,host:'127.0.0.1'});
 const call=async(method,url,user,payload,expected=200)=>{const r=await app.inject({method,url,payload,headers:{authorization:'Bearer '+user.token}});assert.equal(r.statusCode,expected,r.body);return r.json();};
 const chat=body=>({model:'kaka-chat',messages:[{role:'user',content:body}]});
 const gateway='/api/org/ai/hermes/v1/chat/completions',scopeUrl='/api/org/student-protection/'+student.id+'/consent';
 const ledger=()=>Number(row(db,'SELECT COUNT(*) AS n FROM usage_records WHERE org_id=?',[org]).n);
 assert.equal(ledger(),0);
 await call('POST',gateway,student,chat('Explain the area of a square'),403);
 assert.equal(requests.length,0);assert.equal(ledger(),0);
 await call('POST',scopeUrl,other,{scope:'external_ai',granted:true,confirm:true,institution_authorization_confirmed:true},404);
 browser=await chromium.launch({executablePath:process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']});
 const ctx=await browser.newContext({viewport:{width:1440,height:1000}});
 await ctx.route('**/*',r=>r.request().url().startsWith(base+'/')||r.request().url().startsWith('data:')?r.continue():r.abort());
 const page=await ctx.newPage(),errors=[];page.setDefaultTimeout(12000);page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(t=>localStorage.setItem('kaka_admin_token',t),manager.token);await page.goto(base+'/org/student-protection');
 await page.getByTestId('protection-student-id').selectOption(String(student.id));
 await page.getByTestId('protection-status-external_ai').waitFor();
 async function action(scope,grant){await page.getByTestId('protection-'+(grant?'grant-':'revoke-')+scope).click();const confirm=page.getByTestId('protection-consent');await confirm.check();const button=page.getByRole('button',{name:grant?'确认授予单项许可':'确认撤销单项许可',exact:true});const [response]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(scopeUrl)&&r.request().method()==='POST'),button.click()]);assert.equal(response.status(),200,await response.text());}
 await action('external_ai',true);await call('POST',gateway,student,chat('Explain the area of a square'));
 assert.equal(requests.length,1);assert.equal(requests[0].authorized,true);assert.equal(ledger(),1);
 console.log('PASS new student refused before provider and ledger; UI explicit grant enables text');
 await call('POST',gateway,student,chat([{type:'text',text:'Describe this drawing'},{type:'image_url',image_url:{url:'data:image/png;base64,AAAA'}}]),403);
 assert.equal(requests.length,1);assert.equal(ledger(),1);
 await action('external_ai',false);await call('POST',gateway,student,chat('Explain multiplication'),403);
 assert.equal(requests.length,1);assert.equal(ledger(),1);assert.deepEqual(errors,[]);
 console.log('PASS raw media denied independently; UI revocation prevents additional provider calls / ledger (2/2)');
}finally{await browser?.close();await app?.close();db?.close();if(upstream)await new Promise(resolve=>upstream.close(resolve));fs.rmSync(dir,{recursive:true,force:true});}
