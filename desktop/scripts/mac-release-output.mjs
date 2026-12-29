import fs from 'node:fs';import path from 'node:path';
const inside=(parent,child)=>{const r=path.relative(parent,child);return !r||!path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+path.sep);};
// Optional institutional build path: only a NEW physically distinct directory.
export function prepareExclusiveMacRelease(output,source,inputs=[]){
 if(typeof output!=='string'||!path.isAbsolute(output)||path.resolve(output)!==output||!path.basename(output))throw Error('选择新的绝对发布目录。');
 const parent=path.dirname(output),st=fs.lstatSync(parent);
 if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync(parent)!==parent)throw Error('发布目录的父路径必须是真实普通目录。');
 for(const root of [source,...inputs].filter(Boolean)){const p=fs.realpathSync(root);if(inside(p,output)||inside(output,p))throw Error('发布目录不得与源码或运行时输入重叠。');}
 fs.mkdirSync(output,{recursive:false,mode:0o700});return output;
}
