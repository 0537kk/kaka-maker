// Portable work snapshots must be safe as a real folder on both macOS and Windows.
import {HttpError} from './crud.js';
const problem=()=>new HttpError(400,'作品文件路径不适用于安全跨平台存储','invalid_path');
const key=s=>s.normalize('NFC').toUpperCase();
export function portableWorkPath(p){
 if(typeof p!=='string'||!p||p.length>200||p.includes('\\')||p!==p.trim())throw problem();const parts=p.split('/');if(parts.length>7)throw problem();
 for(const name of parts){if(!name||name.startsWith('.')||name.length>255||Buffer.byteLength(name,'utf8')>765||/[\x00-\x1f\x7f\\/:*?"<>|\ufffd]/.test(name)||/[ .]$/.test(name)||/^(?:CON|PRN|AUX|NUL|CLOCK\$|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)/i.test(name)||/~\d+(?:\.|$)/i.test(name)||/^(?:id_rsa|id_ed25519|credentials\.json|secrets\.json)$/i.test(name)||/\.(?:pem|key|p12|pfx|exe|dll|dylib|so|bat|cmd|ps1|app)$/i.test(name))throw problem();}
 if(['META.JSON','CHATS.JSON'].includes(key(parts[0])))throw problem();return p;
}
export function registerPortableWorkPath(seen,p){const rel=portableWorkPath(p),parts=rel.split('/');for(let i=1;i<=parts.length;i++){const name=parts.slice(0,i).join('/'),k=key(name),type=i===parts.length?'file':'dir',old=seen.get(k);if(old&&(old.name!==name||old.type!==type||type==='file'))throw new HttpError(400,'作品路径重复或存在文件夹/大小写/Unicode冲突','duplicate_path');seen.set(k,{name,type});}return rel;}
