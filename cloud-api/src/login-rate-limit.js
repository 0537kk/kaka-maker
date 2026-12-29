// SQLite fixed failure windows; no raw account or IP values are persisted.
// Callers perform check and failure/success mutation within their DB transaction.
import net from 'node:net';
import {row,run} from './db.js';

export const LOGIN_LIMITS=Object.freeze({pair:10,ip:80,window_ms:10*60*1000,max_buckets:50000});
const OTHER=Object.freeze({pair:5,ip:80,window_ms:LOGIN_LIMITS.window_ms,max_buckets:LOGIN_LIMITS.max_buckets});
function canonicalIp(value){
  const ip=typeof value==='string'?value.trim().toLowerCase():'';
  if(net.isIP(ip)===4)return ip;
  if(net.isIP(ip)===6){
    try{
      const canonical=new URL('http://['+ip+']/').hostname.slice(1,-1);
      const m=/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
      if(m){const a=parseInt(m[1],16),b=parseInt(m[2],16);return [a>>8,a&255,b>>8,b&255].join('.');}
      return canonical;
    }catch{}
  }
  return 'unknown';
}
export function loginRateGate(db,{purpose='login',ip,account,at=Date.now()},digest){
  if(!['login','mfa','reauth'].includes(purpose))throw new Error('invalid auth purpose');
  const limits=purpose==='login'?LOGIN_LIMITS:OTHER;
  const normalized=canonicalIp(ip);
  const identity=typeof account==='string'&&account.length>0&&account.length<=128?account:'invalid';
  const buckets=[
    {scope:purpose+'_pair',digest:digest(purpose+'_pair',[normalized,identity]),limit:limits.pair},
    {scope:purpose+'_ip',digest:digest(purpose+'_ip',[normalized]),limit:limits.ip},
  ];
  run(db,'DELETE FROM login_failure_buckets WHERE expires_ms<=?',[at]);
  let wait=0,missing=0;
  for(const b of buckets){
    const current=row(db,'SELECT failures,expires_ms FROM login_failure_buckets WHERE scope=? AND digest=?',[b.scope,b.digest]);
    if(!current){missing++;continue;}
    if(!Number.isSafeInteger(current.failures)||!Number.isSafeInteger(current.expires_ms))throw new Error('invalid auth rate bucket');
    if(current.failures>=b.limit)wait=Math.max(wait,current.expires_ms-at);
  }
  if(missing){
    const totals=row(db,'SELECT COUNT(*) n,MIN(expires_ms) first_expiry FROM login_failure_buckets');
    if(Number(totals.n)+missing>limits.max_buckets)wait=Math.max(wait,Math.max(1000,Number(totals.first_expiry??(at+limits.window_ms))-at));
  }
  return {buckets,at,limits,retryAfter:wait>0?Math.max(1,Math.ceil(wait/1000)):0};
}
export function noteAuthFailure(db,gate){
  if(gate.retryAfter)throw new Error('rate gate closed');
  for(const b of gate.buckets)run(db,`INSERT INTO login_failure_buckets(scope,digest,failures,expires_ms) VALUES(?,?,1,?)
    ON CONFLICT(scope,digest) DO UPDATE SET failures=MIN(login_failure_buckets.failures+1,?)`,
    [b.scope,b.digest,gate.at+gate.limits.window_ms,b.limit]);
}
export function noteAuthSuccess(db,gate){
  const pair=gate.buckets[0];
  run(db,'DELETE FROM login_failure_buckets WHERE scope=? AND digest=?',[pair.scope,pair.digest]);
}
export function authRateError(reply,seconds){
  reply.header('Retry-After',String(seconds));
  return reply.code(429).send({error:{message:'尝试次数过多，请稍后再试',type:'rate_limit_error',code:'too_many_attempts'}});
}
