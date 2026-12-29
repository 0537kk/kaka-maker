import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),require=createRequire(import.meta.url);
const chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';let chromium;try{({chromium}=require('playwright-core'));}catch{}
const digest='a'.repeat(64),source='b'.repeat(64),binding='c'.repeat(64),pid='d'.repeat(48),text='合成真实段落 <script>window.pwned=true</script>';
test('real Chromium import and optional actual-vector admin dialogs: local file selection, two confirmations, exact outgoing model pin and query only', {skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const bundle=await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import Import from './src/pages/KnowledgeFileImport.jsx';import Embed from './src/pages/KnowledgeEmbeddingPanel.jsx';import {auth} from './src/api.js';auth.set('synthetic-token');const node=createRoot(document.getElementById('root'));const props={scope:'org',library:{id:3,canEdit:true},onImported:m=>window.notifications.push(m),onBack:()=>{}};window.showPanel=which=>node.render(React.createElement(which==='import'?Import:Embed,{...props,key:which}));window.showPanel('import');`,resolveDir:root,loader:'jsx'},bundle:true,write:false,platform:'browser',format:'iife',outfile:'fixture.js'});
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 try{
  const page=await browser.newPage(),errors=[],network=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.request().url()==='https://kb.fixture.invalid/'?r.fulfill({body:'<div id="root"></div>',contentType:'text/html'}):(network.push(r.request().url()),r.abort()));await page.goto('https://kb.fixture.invalid/');
  await page.evaluate(({digest,source,binding,pid,text})=>{window.requests=[];window.notifications=[];let indexed=false;const json=x=>Response.json({data:x});
   window.fetch=async(url,opts)=>{const body=opts.body?JSON.parse(opts.body):null;window.requests.push({url,body,method:opts.method,redirect:opts.redirect});
    if(url.endsWith('/import-preview'))return json({preview_id:pid,digest,title:body.title,format:'txt',sha256:source,size_bytes:new TextEncoder().encode(text).length,content:text,segments:[{unit:'line',index:1,start:0,end:text.length}],total_units:1,empty_units:0});
    if(url.endsWith('/import'))return json({id:8,kb_id:3,content:text,source:{sha256:source}});
    if(url.endsWith('/embeddings/status'))return json({configured:true,provider:'openai',provider_host:'api.openai.com',upstream_model:'text-embedding-3-small',binding_version:binding,dimensions:8,library_available:true,library_revision:7,max_chunks_per_document:64,documents:[{id:8,title:'真实文档',chunk_count:1,content_hash:digest,status:indexed?'ready':'not_indexed'}]});
    if(url.endsWith('/embeddings/preview'))return json({id:8,kb_id:3,can_edit:true,content:text,content_hash:digest,chunk_count:1,library_revision:7});
    if(url.endsWith('/embeddings/index')){indexed=true;return json({doc_id:8,indexed_chunks:1,model:'text-embedding-3-small',input_tokens:5});}
    if(url.endsWith('/embeddings/search'))return json({query:body.query,method:'embedding-cosine',model:'text-embedding-3-small',input_tokens:3,indexed_documents:1,results:[{kb_id:3,doc_id:8,doc_title:'真实文档',excerpt:text,start:0,end:text.length,score:.83,source:{format:'pdf',unit:'page',index:2}}]});
    return Response.json({error:{message:'unexpected'}},{status:400});
   };
  },{digest,source,binding,pid,text});
  await page.addScriptTag({content:bundle.outputFiles.find(x=>x.path.endsWith('.js')).text});
  const imp=page.getByTestId('knowledge-file-import');await imp.locator('input[type=file]').setInputFiles({name:'synthetic.txt',mimeType:'text/plain',buffer:Buffer.from(text)});
  const parse=imp.getByRole('button',{name:'解析并预览正文'});assert.equal(await parse.isDisabled(),true);assert.deepEqual(await page.evaluate(()=>window.requests),[]);
  await imp.locator('input[type=checkbox]').check();await parse.click();
  const preview=page.getByTestId('knowledge-file-preview');await preview.getByText(text,{exact:true}).waitFor();assert.equal(await page.evaluate(()=>window.pwned),undefined);
  const actual=(await page.evaluate(()=>window.requests))[0];assert.equal(actual.redirect,'error');assert.equal(Buffer.from(actual.body.content_base64,'base64').toString(),text);assert.equal(actual.body.confirmed,true);
  const commit=preview.getByRole('button',{name:'确认导入所示正文'});assert.equal(await commit.isDisabled(),true);await preview.locator('input[type=checkbox]').check();await commit.click();
  await page.waitForFunction(()=>window.notifications.length===1);const save=(await page.evaluate(()=>window.requests))[1];assert.deepEqual(save.body,{kb_id:3,preview_id:pid,expected_digest:digest,confirm_import:true});
  assert.equal(Object.hasOwn(save.body,'content_base64'),false);await page.evaluate(()=>window.showPanel('embed'));
  const embed=page.getByTestId('knowledge-embedding-panel');await embed.getByText('api.openai.com',{exact:false}).first().waitFor();
  await embed.getByRole('button',{name:'核对正文并建立向量'}).click();await embed.getByText(text,{exact:true}).waitFor();
  const submit=embed.getByRole('button',{name:'确认外发所示正文并建立向量'});assert.equal(await submit.isDisabled(),true);assert.equal((await page.evaluate(()=>window.requests)).filter(x=>x.method==='POST').length,2);
  await embed.locator('input[type=checkbox]').first().check();await submit.click();await embed.getByText(/当前版本已建立/).waitFor();
  const indexed=(await page.evaluate(()=>window.requests)).find(x=>x.url.endsWith('/embeddings/index'));assert.equal(indexed.body.expected_digest,digest);assert.equal(indexed.body.expected_binding_version,binding);assert.equal(indexed.body.expected_library_revision,7);assert.equal(Object.hasOwn(indexed.body,'content'),false);
  await embed.getByLabel('语义查询词').fill('合成查询');const search=embed.getByRole('button',{name:'确认真实向量检索'});assert.equal(await search.isDisabled(),true);await embed.locator('input[type=checkbox]').check();await search.click();
  const result=page.getByTestId('knowledge-vector-results');await result.getByText(/PDF第2页/).waitFor();assert.equal(await page.evaluate(()=>window.pwned),undefined);
  const q=(await page.evaluate(()=>window.requests)).find(x=>x.url.endsWith('/embeddings/search'));assert.equal(q.body.query,'合成查询');assert.equal(q.body.confirmed,true);assert.equal(Object.hasOwn(q.body,'content'),false);assert.deepEqual(errors,[]);assert.deepEqual(network,[]);
 }finally{await browser.close();}
});
