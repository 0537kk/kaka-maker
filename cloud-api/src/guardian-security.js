// Separate credentials for the optional, read-only guardian service. Neither
// invitation/session tokens nor guardian passwords are regular user JWTs.
import crypto from 'node:crypto';
import {HttpError} from './crud.js';

const TOKEN_LENGTH=43;
const LOGIN_LENGTH=24;
const TOKEN_PURPOSES=new Set(['invite','session']);
const RATE_PURPOSES=new Set(['ip','login','invite','issue','student','global']);
const RATE_SECRETS=new WeakMap();
const OLD_DEVELOPMENT_SECRET='kaka-dev-secret-change-in-production';
const CONTROL=/[\x00-\x1f\x7f-\x9f]/;
const UNPAIRED_SURROGATE=/\p{Cs}/u;

function usableSecret(value){
 return typeof value==='string'&&value.length>=32&&value.length<=1024&&Buffer.byteLength(value,'utf8')>=32&&value.trim()===value&&
  !CONTROL.test(value)&&!UNPAIRED_SURROGATE.test(value)&&value!==OLD_DEVELOPMENT_SECRET;
}
function hmac(key,data){return crypto.createHmac('sha256',key).update(data).digest();}

// Only non-sensitive status leaves this function. The derived rate-limiter
// key is tied to the genuine frozen config object, not a caller's copy or a
// request-body field. No implicit default or JWT fallback in any environment.
export function guardianConfig(env=process.env){
 const enabled=env?.KAKA_GUARDIAN_ENABLED==='true';
 const explicit=env?.KAKA_GUARDIAN_RATE_SECRET,jwt=env?.KAKA_JWT_SECRET;
 const configured=usableSecret(explicit)&&explicit!==jwt,available=enabled&&configured;
 const config=Object.freeze({enabled,configured,available,reason:!enabled?'disabled':configured?'ready':'rate_secret_unavailable'});
 if(available)RATE_SECRETS.set(config,hmac(explicit,'kaka-guardian-rate-key-v1\0dedicated'));
 return config;
}

export function generateGuardianToken(){return crypto.randomBytes(32).toString('base64url');}
function tokenBytes(token){
 if(typeof token!=='string'||token.length!==TOKEN_LENGTH||!/^[A-Za-z0-9_-]+$/.test(token))return null;
 const raw=Buffer.from(token,'base64url');
 // Require canonical pad bits. Node's permissive Base64 decoder accepts
 // multiple textual aliases for the same bytes unless round-tripped.
 return raw.length===32&&raw.toString('base64url')===token?raw:null;
}
export function guardianTokenDigest(token,purpose){
 if(!TOKEN_PURPOSES.has(purpose))return null;
 const raw=tokenBytes(token);
 return raw?crypto.createHash('sha256').update('kaka-guardian-token-v1\0'+purpose+'\0').update(raw).digest('hex'):null;
}
export function generateGuardianLoginId(){return crypto.randomBytes(12).toString('hex');}
export function normalizeGuardianLoginId(value){
 return typeof value==='string'&&value.length===LOGIN_LENGTH&&/^[a-f0-9]+$/.test(value)?value:null;
}
export function parseGuardianAuthorization(headers){
 if(!headers||typeof headers!=='object'||Array.isArray(headers))return null;
 // HTTP field names and auth scheme are case-insensitive. No duplicate
 // field/array, extra space, whitespace, Bearer, or combined credentials.
 const keys=Object.keys(headers).filter(k=>k.toLowerCase()==='authorization');
 if(keys.length!==1)return null;
 const value=headers[keys[0]];
 if(typeof value!=='string'||value.length!==TOKEN_LENGTH+9||!/^Guardian /i.test(value))return null;
 const token=value.slice(9);
 return tokenBytes(token)?token:null;
}

const SCRYPT_FORMAT='guardian-scrypt-v1';
const SCRYPT_DOMAIN='kaka-guardian-password-v1\0';
const SCRYPT_OPTIONS=Object.freeze({N:32768,r:8,p:1,maxmem:64*1024*1024});
const SALT_SIZE=16,KEY_SIZE=32;
const STORED_LENGTH=SCRYPT_FORMAT.length+1+SALT_SIZE*2+1+KEY_SIZE*2;
const STORED_PATTERN=/^guardian-scrypt-v1\$([a-f0-9]{32})\$([a-f0-9]{64})$/;
// Dummy material is process-local, independent, and never exported. Unknown
// accounts, malformed hashes and invalid supplied passwords still take the
// exact same KDF cost and perform one fixed-size comparison. The HTTP layer
// must reserve a persistent rate-limiter attempt BEFORE calling this helper.
const DUMMY_PASSWORD='guardian-invalid-password-v1';
const DUMMY_SALT=crypto.randomBytes(SALT_SIZE),DUMMY_HASH=crypto.randomBytes(KEY_SIZE);
export function validGuardianPassword(value){
 return typeof value==='string'&&value.length>=10&&value.length<=128&&Buffer.byteLength(value,'utf8')<=512&&
  value.trim().length>0&&!CONTROL.test(value)&&!UNPAIRED_SURROGATE.test(value);
}
function passwordKey(password,salt){return crypto.scryptSync(SCRYPT_DOMAIN+password,salt,KEY_SIZE,SCRYPT_OPTIONS);}
export function hashGuardianPassword(password){
 if(!validGuardianPassword(password))throw new HttpError(400,'家长密码须为 10 至 128 个字符，不含控制字符。','invalid_guardian_password');
 const salt=crypto.randomBytes(SALT_SIZE),key=passwordKey(password,salt);
 return SCRYPT_FORMAT+'$'+salt.toString('hex')+'$'+key.toString('hex');
}
export function verifyGuardianPassword(password,stored){
 const passwordValid=validGuardianPassword(password);
 const match=typeof stored==='string'&&stored.length===STORED_LENGTH?STORED_PATTERN.exec(stored):null;
 const salt=match?Buffer.from(match[1],'hex'):DUMMY_SALT;
 const expected=match?Buffer.from(match[2],'hex'):DUMMY_HASH;
 const actual=passwordKey(passwordValid?password:DUMMY_PASSWORD,salt);
 const equal=crypto.timingSafeEqual(actual,expected);
 return passwordValid&&match!==null&&equal;
}

// Never persist raw request IPs, login identifiers or credentials as limiter
// keys. Distinguish the action's namespace from the identity to avoid sharing
// or poisoning unrelated limit buckets. The caller supplies trusted req.ip
// rather than an arbitrary unverified request header, and handles null by
// refusing the protected operation.
export function guardianRateKey(config,purpose,identity){
 const key=RATE_SECRETS.get(config);
 if(!key||!RATE_PURPOSES.has(purpose)||typeof identity!=='string'||!identity.length||identity.length>512||
    Buffer.byteLength(identity,'utf8')>2048||identity.trim()!==identity||CONTROL.test(identity)||UNPAIRED_SURROGATE.test(identity))return null;
 return hmac(key,'kaka-guardian-rate-identity-v1\0'+purpose+'\0'+identity).toString('hex');
}
