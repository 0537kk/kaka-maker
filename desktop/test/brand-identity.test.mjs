import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{validateBrandConfig,loadBrandConfig,resolveBrandApiBase,brandUserDataName,initializeBrandIdentity,verifyBrandStorage}=require('../electron/brand-identity.cjs');
const original=JSON.parse(fs.readFileSync(new URL('../brand.json',import.meta.url),'utf8'));
const clone=(extra={})=>({...original,slug:'starlab',product_name:'星火创客',name_en:'STAR LAB',short_name:'星火',persona:'小星',ascii_name:'StarLab',product_id:'cn.starlab.desktop',api_base:'https://lab.example.invalid',accent_color:'#147D64',mark:'S',...extra});
test('exact schema/default identity and distinct white-label product; invalid fields/API origins fail closed',()=>{
 assert.deepEqual(validateBrandConfig(original),original);assert.deepEqual(validateBrandConfig(clone()),clone());assert.ok(Object.isFrozen(validateBrandConfig(clone())));
 assert.equal(brandUserDataName(validateBrandConfig(original)),null);assert.equal(brandUserDataName(validateBrandConfig(clone())),'starlab--cn.starlab.desktop');
 for(const bad of [{slug:'kaka'},{product_id:original.product_id},{ascii_name:'kakamaker'},{slug:'CON'},{slug:'con'},{slug:'a--b'},{slug:'../bad'},{product_id:'cn..bad'},{product_id:'cn.Bad'},{product_name:'星火<script>'},{persona:'小星\n秘密'},{name_en:'STAR  LAB'},{name_en:'星星'},{mark:'K'},{accent_color:'#aa0000'},{api_base:'http://remote.example.invalid'},{api_base:'https://user:secret@lab.example.invalid'},{api_base:'https://lab.example.invalid/path'},{api_key:'secret'}])assert.throws(()=>validateBrandConfig(clone(bad)),undefined,JSON.stringify(bad));
 assert.throws(()=>validateBrandConfig({...original,product_name:'其他品牌'}));
 assert.equal(resolveBrandApiBase(validateBrandConfig(clone()),'https://another.example.invalid/'),'https://another.example.invalid');
 assert.equal(resolveBrandApiBase(validateBrandConfig(clone()),'http://127.0.0.1:9000'),'http://127.0.0.1:9000');
 assert.throws(()=>resolveBrandApiBase(validateBrandConfig(clone()),'http://another.example.invalid'));
 assert.equal(resolveBrandApiBase(validateBrandConfig(original),'http://fixture.invalid'),'http://fixture.invalid');
});
test('clone data root selected before setName, distinct brand marker, no original/foreign adoption; explicit override only fresh/matching directory',t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-brand-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const prior=path.join(base,original.product_name);fs.mkdirSync(prior);fs.writeFileSync(path.join(prior,'session.bin'),'synthetic original session');
 function app(){const calls=[];let root=null,name='';return {calls,getPath(k){calls.push(['getPath',k]);if(k==='appData')return base;if(k==='userData')return root||path.join(base,name);throw Error('unexpected');},setPath(k,v){calls.push(['setPath',k,v]);root=v;},setName(v){calls.push(['setName',v]);name=v;}};}
 const stock=app(),normal=initializeBrandIdentity(stock,validateBrandConfig(original),{});assert.equal(normal.userData,null);assert.deepEqual(stock.calls,[['setName',original.product_name]]);
 const a=app(),first=initializeBrandIdentity(a,validateBrandConfig(clone()),{});assert.match(first.userData,/starlab--cn\.starlab\.desktop$/);assert.ok(a.calls.findIndex(c=>c[0]==='setPath')<a.calls.findIndex(c=>c[0]==='setName'));assert.deepEqual(fs.readdirSync(first.userData),['.brand-identity.json']);assert.equal(fs.readFileSync(path.join(prior,'session.bin'),'utf8'),'synthetic original session');
 assert.doesNotThrow(()=>verifyBrandStorage(first.userData,validateBrandConfig(clone())));const same=initializeBrandIdentity(app(),validateBrandConfig(clone()),{});assert.equal(same.userData,first.userData);
 const other=validateBrandConfig(clone({slug:'moonlab',product_id:'cn.moonlab.desktop',ascii_name:'MoonLab',mark:'M'}));assert.notEqual(initializeBrandIdentity(app(),other,{}).userData,first.userData);
 assert.throws(()=>initializeBrandIdentity(app(),other,{userDataOverride:first.userData}));
 assert.throws(()=>initializeBrandIdentity(app(),validateBrandConfig(clone()),{userDataOverride:prior}));
 assert.throws(()=>initializeBrandIdentity(app(),validateBrandConfig(original),{userDataOverride:first.userData}));
 const unknown=path.join(base,'unknown-existing');fs.mkdirSync(unknown);fs.writeFileSync(path.join(unknown,'session.bin'),'unknown');assert.throws(()=>initializeBrandIdentity(app(),other,{userDataOverride:unknown}));assert.equal(fs.readFileSync(path.join(unknown,'session.bin'),'utf8'),'unknown');
 const explicit=path.join(base,'explicit-fresh');const e=initializeBrandIdentity(app(),other,{userDataOverride:explicit});assert.equal(fs.realpathSync(explicit),e.userData);assert.doesNotThrow(()=>verifyBrandStorage(e.userData,other));
});
test('missing/malformed/duplicate local config never reverts to original identity',t=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-brandconfig-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
 const f=path.join(d,'brand.json');assert.throws(()=>loadBrandConfig(f));fs.writeFileSync(f,JSON.stringify(clone()));assert.deepEqual(loadBrandConfig(f),clone());
 fs.writeFileSync(f,JSON.stringify(clone()).replace('"schema":1','"schema":1,"schema":1'));assert.throws(()=>loadBrandConfig(f));
 fs.writeFileSync(f,'{"schema":1}');assert.throws(()=>loadBrandConfig(f));
});
