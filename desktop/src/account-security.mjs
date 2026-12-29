export function safeDesktopAuthBase(base){
 try{const u=new URL(base);return !u.username&&!u.password&&!u.search&&!u.hash&&(u.protocol==='https:'||u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname));}catch{return false;}
}
export function projectedLoginChallenge(value){
 if(!value||!['mfa','password'].includes(value.challenge)||typeof value.challenge_id!=='string'||! /^[a-f0-9]{32}$/.test(value.challenge_id)||!Number.isInteger(value.expires_in)||value.expires_in<1||value.expires_in>600)return null;
 return {challenge:value.challenge,challenge_id:value.challenge_id,expires_in:value.expires_in};
}
export function securityFactor(type,raw){
 const code=typeof raw==='string'?raw.trim():'';
 if(type==='totp'&&/^\d{6}$/.test(code))return {type,code};
 if(type==='recovery'&&code.length===19&&/^[A-Z2-7]{4}(?:-[A-Z2-7]{4}){3}$/.test(code.toUpperCase()))return {type,code:code.toUpperCase()};
 throw Error('请输入 6 位动态验证码或一枚完整、未使用的恢复码。');
}
