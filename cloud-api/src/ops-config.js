// Deployment configuration only. Do not resolve hostnames or consult the network.
import {isIP} from 'node:net';

const invalid=()=>{
  const error=new Error('Invalid trusted proxy configuration: use explicit IP addresses or nonzero CIDR ranges');
  error.code='invalid_trusted_proxy_config';throw error;
};
const maxListLength=4096,maxEntries=64;
const mappedPrefix=0xffffn<<32n;
const mask=(value,width,prefix)=>{
  const shift=BigInt(width-prefix);return (value>>shift)<<shift;
};
function ipv4Number(address){
  return address.split('.').reduce((v,octet)=>(v<<8n)|BigInt(octet),0n);
}
function ipv6Number(address){
  // WHATWG's IPv6 serializer canonicalizes mixed IPv6/IPv4 syntax and case.
  const normalized=new URL('http://['+address+']/').hostname.slice(1,-1);
  const [head,tail]=normalized.split('::');
  const left=head?head.split(':'):[],right=tail?tail.split(':'):[];
  const groups=tail===undefined?left:[...left,...Array(8-left.length-right.length).fill('0'),...right];
  return groups.reduce((v,group)=>(v<<16n)|BigInt('0x'+group),0n);
}
function addressText(value,width){
  if(width===32)return [24n,16n,8n,0n].map(shift=>String((value>>shift)&255n)).join('.');
  const groups=Array.from({length:8},(_,i)=>((value>>BigInt((7-i)*16))&65535n).toString(16));
  return new URL('http://['+groups.join(':')+']/').hostname.slice(1,-1);
}
function canonicalRange(input){
  const [address,prefixText,...extra]=input.split('/');
  const family=isIP(address);
  if(extra.length||!family||address.includes('%')||/[\u0000-\u001f\u007f]/.test(address))invalid();
  let width=family===4?32:128,prefix=width;
  if(prefixText!==undefined){
    if(!/^[1-9][0-9]{0,2}$/.test(prefixText))invalid();
    prefix=Number(prefixText);if(prefix>width)invalid();
  }
  let value=family===4?ipv4Number(address):ipv6Number(address);
  // IPv4-mapped /96 or a broader range containing the entire mapped address
  // space would silently trust every IPv4 peer. Canonicalize narrower mappings.
  if(width===128){
    if(prefix<=96&&mask(value,128,prefix)===mask(mappedPrefix,128,prefix))invalid();
    if((value>>32n)===0xffffn){value&=0xffffffffn;width=32;prefix-=96;}
  }
  if(prefix<=0)invalid();
  value=mask(value,width,prefix);
  if(value===0n)invalid(); // unspecified/zero network is not a proxy identity
  return addressText(value,width)+(prefix===width?'':'/'+prefix);
}
export function trustedProxyConfig(env=process.env){
  const flag=env.KAKA_TRUST_PROXY,list=env.KAKA_TRUSTED_PROXY_CIDRS;
  if(flag!==undefined&&flag!==''&&flag!=='true'&&flag!=='false')invalid();
  if(list===undefined||list===''){
    if(flag==='true'){
      if(env.NODE_ENV==='production')invalid();
      return true; // historical local-development behavior only
    }
    return false;
  }
  if(flag==='false'||typeof list!=='string'||list.length>maxListLength||/[\u0000-\u001f\u007f]/.test(list))invalid();
  const entries=list.split(',');if(entries.length>maxEntries||entries.some(x=>!x.trim()))invalid();
  try{return [...new Set(entries.map(x=>canonicalRange(x.trim())))];}catch{invalid();}
}
