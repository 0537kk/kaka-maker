import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

assert.equal(process.platform,'win32');
assert.equal(process.arch,'x64');
const [bundle,library]=process.argv.slice(2);
const { _electron: electron }=createRequire(import.meta.url)(library);
const executablePath=path.join(bundle,'KakaMaker-win32-x64','KakaMaker.exe');
const userData=fs.mkdtempSync(path.join(os.tmpdir(),'咔咔 测试-'));
const env={...process.env,KAKA_USER_DATA:userData,KAKA_NO_KEYCHAIN:'1',KAKA_HERMES_LOG:'1',KAKA_RUNTIME_MIRROR:'http://127.0.0.1:1/runtime'};
let stamp;
for (const source of ['portable','cache']) {
  const app=await electron.launch({executablePath,cwd:path.dirname(executablePath),env,timeout:60000});
  app.process().stdout?.on('data', chunk => {
    for (const line of String(chunk).split('\n')) {
      const detail=line.match(/(?:ModuleNotFoundError|ImportError|OSError|UnicodeEncodeError|PermissionError): [^\r\n]{1,180}/);
      if (detail) console.error(detail[0]);
    }
  });
  try {
    const page=await app.firstWindow({timeout:60000});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.waitForFunction(()=>window.kaka?.engine?.status);
    const end=Date.now()+240000;
    let last;
    while (true) {
      const s=await page.evaluate(()=>window.kaka.engine.status());
      const step=[s.state,s.bootstrap?.state,s.bootstrap?.source,s.stage].join(' / ');
      if (step!==last) { console.log(step); last=step; }
      if (s.state==='error'||s.bootstrap?.state==='error') throw Error(s.bootstrap?.error||s.error||step);
      if (s.ready && s.state==='ready') {
        assert.equal(s.engine,'hermes-agent');
        assert.equal(s.model,'kaka-local');
        assert.equal(s.bootstrap.source,source);
        assert.ok(s.tools.includes('write_file'));
        if (stamp) assert.equal(s.bootstrap.installedAt,stamp);
        stamp=s.bootstrap.installedAt;
        break;
      }
      assert.ok(Date.now()<end,'Local engine startup deadline exceeded');
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    await page.locator('.login-page').waitFor({timeout:30000});
    assert.equal(await app.evaluate(({app})=>app.getVersion()), '1.4.0');
    const persona = await page.evaluate(async () => (await window.kaka.app.info()).persona);
    assert.equal(persona, '咔咔');
    assert.equal(await page.locator('.art-bubble b').textContent(), persona);
    console.log('Verified packaged assistant identity: ' + persona);
    await page.locator('.login-brand-row .brand-image').waitFor();
    assert.equal(await page.evaluate(async()=>{
      const img = new Image();
      img.src = document.querySelector('link[rel=icon]').href;
      await img.decode();
      return img.naturalWidth===512 && getComputedStyle(document.querySelector('.login-brand-row .brand-image')).backgroundImage.includes(img.src);
    }), true);
    assert.deepEqual(errors,[]);
    console.log('Verified Windows EXE login, Python, Hermes and local model with '+source);
  } finally {
    await app.close();
  }
}
