// Pure demo credential policy. No database, configuration files, network or
// authentication key access. The historical digest is a DENYLIST entry
// only, never an authentication credential or password-storage mechanism.
import crypto from 'node:crypto';

const DEMO_PASSWORDS=new Set(['123456','1234567890','0123456789','password123','qwerty12345','kaka123456','org123456','teacher123','student123','kakadevonlyfixture!2026','whitelabeldemoonly123']);
const LEGACY_WEAK_PASSWORD_SHA256='d3e31e7335be40406e745368b8920debed91fef97ef5b0e3bd3790da29c39405';
export function isDeniedLegacyPasswordDigest(digest){
 return typeof digest==='string'&&digest.length===64&&digest===LEGACY_WEAK_PASSWORD_SHA256;
}
export function isUnsafeProductionPassword(password){
 if(typeof password!=='string')return false;
 const normalized=password.toLowerCase();
 return DEMO_PASSWORDS.has(normalized)||isDeniedLegacyPasswordDigest(crypto.createHash('sha256').update(normalized,'utf8').digest('hex'));
}
export function demoAccountsEnabled(env=process.env){
 return (env.NODE_ENV==='development'||env.NODE_ENV==='test')&&env.KAKA_DEMO_ACCOUNTS_ENABLED==='true';
}
