import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
 guardianConfig,generateGuardianToken,guardianTokenDigest,
 generateGuardianLoginId,normalizeGuardianLoginId,validGuardianPassword,
 hashGuardianPassword,verifyGuardianPassword,parseGuardianAuthorization,guardianRateKey,
} from '../src/guardian-security.js';

const rate='synthetic-guardian-rate-key-9a0f768c-20b2-4134-b424';
const jwt='synthetic-test-jwt-key-89f2ebd8-6903-4c09';
const production={NODE_ENV:'production',KAKA_GUARDIAN_ENABLED:'true',KAKA_GUARDIAN_RATE_SECRET:rate,KAKA_JWT_SECRET:jwt};
const hex64=/^[a-f0-9]{64}$/;
const canonical=crypto.randomBytes(32).toString('base64url');
const password='合成家长测试密码-2027-🧪';

// No real users, account passwords, IPs, secrets or network requests.
test('guardian invitations and sessions are independently domain-separated opaque canonical 256-bit tokens',()=>{
 const tokens=Array.from({length:128},generateGuardianToken);
 assert.equal(new Set(tokens).size,tokens.length);
 for(const token of tokens){
  assert.match(token,/^[A-Za-z0-9_-]{43}$/);
  const raw=Buffer.from(token,'base64url');assert.equal(raw.length,32);assert.equal(raw.toString('base64url'),token);
  for(const purpose of ['invite','session']){
   const expected=crypto.createHash('sha256').update('kaka-guardian-token-v1\0'+purpose+'\0').update(raw).digest('hex');
   assert.equal(guardianTokenDigest(token,purpose),expected);
  }
  assert.notEqual(guardianTokenDigest(token,'invite'),guardianTokenDigest(token,'session'));
 }
 const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
 const alias=canonical.slice(0,-1)+alphabet[alphabet.indexOf(canonical.at(-1))+1];
 assert.equal(Buffer.from(alias,'base64url').toString('base64url'),canonical,'modified low pad bits alias decoded bytes');
 for(const invalid of ['',null,{},[],42,canonical+'=',canonical+'\n',' '+canonical,canonical.slice(1),canonical.replace(/./,'+'),alias,'x'.repeat(10000)]){
  assert.equal(guardianTokenDigest(invalid,'invite'),null);
  assert.equal(guardianTokenDigest(invalid,'session'),null);
 }
 for(const invalid of [null,undefined,'','jwt','otp','invitation','invite\0session'])assert.equal(guardianTokenDigest(canonical,invalid),null);
});

test('Guardian authorization is distinct from Bearer, accepts only one exact header and one canonical token',()=>{
 for(const headers of [{authorization:'Guardian '+canonical},{Authorization:'gUaRdIaN '+canonical},{AUTHORIZATION:'GUARDIAN '+canonical}])assert.equal(parseGuardianAuthorization(headers),canonical);
 const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
 const alias=canonical.slice(0,-1)+alphabet[alphabet.indexOf(canonical.at(-1))+1];
 for(const headers of [null,[],{},Object.create({authorization:'Guardian '+canonical}),{authorization:['Guardian '+canonical]},{authorization:'Bearer '+canonical},{authorization:'Basic '+canonical},
  {authorization:'Guardian  '+canonical},{authorization:'Guardian\t'+canonical},{authorization:' Guardian '+canonical},{authorization:'Guardian '+canonical+'\n'},
  {authorization:'Guardian '+canonical+'='},{authorization:'Guardian '+alias},{authorization:'Guardian '+canonical+', Guardian '+canonical},
  {authorization:'Guardian '+canonical,Authorization:'Guardian '+canonical},{authorization:canonical},{authorization:42}])assert.equal(parseGuardianAuthorization(headers),null);
});

test('login identifier is high entropy but not a bearer credential; strict lowercase fixed length',()=>{
 const ids=Array.from({length:128},generateGuardianLoginId);
 assert.equal(new Set(ids).size,ids.length);
 for(const id of ids){assert.match(id,/^[a-f0-9]{24}$/);assert.equal(normalizeGuardianLoginId(id),id);assert.equal(guardianTokenDigest(id,'session'),null);}
 for(const bad of [null,42,{},[],ids[0]+'\n',' '+ids[0],'ABCDEF1234567890ABCDEF12',ids[0].slice(1),ids[0]+'a','g'.repeat(24),canonical,'a'.repeat(10000)])assert.equal(normalizeGuardianLoginId(bad),null);
});

test('feature is opt-in and all environments require their own dedicated secret; status and config expose no secrets',()=>{
 const disabled=guardianConfig({});assert.equal(disabled.enabled,false);assert.equal(disabled.available,false);assert.equal(disabled.reason,'disabled');
 for(const v of ['',false,true,'TRUE','1','yes',' true ','false'])assert.equal(guardianConfig({...production,KAKA_GUARDIAN_ENABLED:v}).available,false);
 for(const invalid of [undefined,'short','x'.repeat(31),' '.repeat(35),rate+'\n',' '+rate,jwt]){
  const c=guardianConfig({...production,KAKA_GUARDIAN_RATE_SECRET:invalid});assert.deepEqual(c,{enabled:true,configured:false,available:false,reason:'rate_secret_unavailable'});
  assert.equal(guardianRateKey(c,'ip','192.0.2.11'),null);
 }
 const c=guardianConfig(production);assert.deepEqual(c,{enabled:true,configured:true,available:true,reason:'ready'});assert.ok(Object.isFrozen(c));
 assert.ok(!JSON.stringify(c).includes(rate)&&!JSON.stringify(c).includes(jwt));assert.equal(guardianRateKey({...c},'ip','192.0.2.11'),null);
 for(const NODE_ENV of ['test','development',undefined]){
  assert.equal(guardianConfig({NODE_ENV,KAKA_GUARDIAN_ENABLED:'true',KAKA_JWT_SECRET:jwt}).available,false);
  assert.equal(guardianConfig({NODE_ENV,KAKA_GUARDIAN_ENABLED:'true',KAKA_GUARDIAN_RATE_SECRET:'',KAKA_JWT_SECRET:jwt}).available,false);
 }
 assert.equal(guardianConfig({NODE_ENV:'test',KAKA_GUARDIAN_ENABLED:'true'}).available,false);
 assert.equal(guardianConfig({NODE_ENV:'test',KAKA_GUARDIAN_ENABLED:'true',KAKA_GUARDIAN_RATE_SECRET:'bad',KAKA_JWT_SECRET:jwt}).available,false);
 assert.equal(guardianConfig({...production,NODE_ENV:'test'}).available,true);
});

test('rate limiter keys are deterministic within one secret and purpose, separated across identities/domains/configs',()=>{
 const c=guardianConfig(production),same=guardianConfig({...production}),identity='192.0.2.11';
 const fields=['ip','login','invite','issue','student','global'];const keys=fields.map(p=>guardianRateKey(c,p,identity));
 assert.equal(new Set(keys).size,fields.length);
 for(let i=0;i<fields.length;i++){
  const key=keys[i];assert.match(key,hex64);assert.equal(guardianRateKey(same,fields[i],identity),key);assert.ok(!key.includes(identity));
 }
 const derived=crypto.createHmac('sha256',rate).update('kaka-guardian-rate-key-v1\0dedicated').digest();
 const expected=crypto.createHmac('sha256',derived).update('kaka-guardian-rate-identity-v1\0ip\0'+identity).digest('hex');
 assert.equal(keys[0],expected);
 assert.notEqual(guardianRateKey(c,'ip','192.0.2.12'),keys[0]);
 assert.notEqual(guardianRateKey(guardianConfig({...production,KAKA_GUARDIAN_RATE_SECRET:rate+'x'}),'ip',identity),keys[0]);
 const testConfig=guardianConfig({...production,NODE_ENV:'test'});
 assert.equal(guardianRateKey(testConfig,'ip',identity),keys[0]);
 assert.equal(guardianRateKey(guardianConfig({NODE_ENV:'test',KAKA_GUARDIAN_ENABLED:'true',KAKA_JWT_SECRET:jwt}),'ip',identity),null);
 for(const v of [null,undefined,0,{},[],true,'',' '.repeat(11),'x\0y','x\n',' x','x ','x'.repeat(513),'\ud800'])assert.equal(guardianRateKey(c,'ip',v),null);
 for(const v of [null,undefined,'invalid','ip\0login'])assert.equal(guardianRateKey(c,v,identity),null);
});

test('guardian password has independent versioned format and random salt; no silent coercion, trimming or truncation',()=>{
 assert.equal(validGuardianPassword(password),true);assert.equal(validGuardianPassword('a'.repeat(10)),true);assert.equal(validGuardianPassword('中'.repeat(128)),true);
 for(const p of [null,undefined,123456789012,{},[],'a'.repeat(9),'b'.repeat(129),' '.repeat(10),'password-\u0000','password-\n','password-\ud800'])assert.equal(validGuardianPassword(p),false);
 assert.throws(()=>hashGuardianPassword('too short'),e=>e.statusCode===400&&e.code==='invalid_guardian_password'&&!e.message.includes('too short'));
 const a=hashGuardianPassword(password),b=hashGuardianPassword(password);
 assert.match(a,/^guardian-scrypt-v1\$[a-f0-9]{32}\$[a-f0-9]{64}$/);assert.notEqual(a,b);assert.notEqual(a.split('$')[1],b.split('$')[1]);assert.ok(!a.includes(password));
 const [format,salt,digest]=a.split('$');assert.equal(verifyGuardianPassword(password,a),true);assert.equal(verifyGuardianPassword(password,b),true);
 assert.equal(crypto.scryptSync('kaka-guardian-password-v1\0'+password,Buffer.from(salt,'hex'),32,{N:32768,r:8,p:1,maxmem:64*1024*1024}).toString('hex'),digest);
 assert.equal(verifyGuardianPassword(password+'x',a),false);assert.equal(verifyGuardianPassword(' '+password,a),false);
 assert.equal(verifyGuardianPassword(password,'scrypt$'+salt+'$'+digest),false);
 assert.equal(verifyGuardianPassword(password,format+'$'+salt+'$'+digest+'\n'),false);
});

test('unknown account, malformed stored hash and invalid password execute exactly one fixed-cost scrypt and equal-sized safe comparison',t=>{
 const stored=hashGuardianPassword(password),scrypt=crypto.scryptSync,compare=crypto.timingSafeEqual;let work=[],comparisons=[];
 t.mock.method(crypto,'scryptSync',(input,salt,length,options)=>{work.push({input,salt,length,options});return scrypt(input,salt,length,options);});
 t.mock.method(crypto,'timingSafeEqual',(a,b)=>{comparisons.push([a.length,b.length]);return compare(a,b);});
 for(const [p,h,wanted] of [[password,stored,true],[password+'x',stored,false],[password,null,false],[password,{},false],[password,'scrypt$'+'0'.repeat(32)+'$'+'0'.repeat(64),false],['a'.repeat(9),stored,false],['x'.repeat(100000),null,false],[123,stored,false]]){
  work=[];comparisons=[];assert.equal(verifyGuardianPassword(p,h),wanted);assert.equal(work.length,1);assert.equal(work[0].salt.length,16);assert.equal(work[0].length,32);
  assert.deepEqual(work[0].options,{N:32768,r:8,p:1,maxmem:64*1024*1024});assert.ok(Buffer.byteLength(work[0].input)<600);assert.deepEqual(comparisons,[[32,32]]);
 }
});
