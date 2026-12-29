// Synthetic explicit institutional grants only for positive-path tests. Real
// accounts are never seeded or changed by desktop tests.
export function syntheticGrant(denied=[]){
 const entry={granted:true,status:'granted',verified_at:new Date(Date.now()-1000).toISOString(),expires_at:new Date(Date.now()+86400000).toISOString(),revoked_at:null};
 return {scopes:Object.fromEntries(['external_ai','media_upload','public_share'].map(key=>[key,denied.includes(key)?{granted:false,status:'not_granted',verified_at:null,expires_at:null,revoked_at:null}:{...entry}]))};
}
