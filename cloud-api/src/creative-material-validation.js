import fs from 'node:fs';
import {HttpError} from './crud.js';
import {COURSE_ASSET_FORMATS,validateAssetFileName,validateAssetSize,validateCourseAsset,plainAssetText,MAX_VIDEO_PREVIEW} from './course-asset-validation.js';
const MiB=1024*1024;
export const CREATIVE_FORMATS=Object.freeze({...COURSE_ASSET_FORMATS,wav:{mime:'audio/wav',extensions:['wav'],max:32*MiB}});
export const MAX_MATERIAL_BYTES=100*MiB,MAX_IMPORT_BYTES=8*MiB;
export const materialType=f=>({png:'image',jpeg:'image',mp4:'video',wav:'audio',pdf:'doc',pptx:'doc'})[f]||null;
export const canPreview=(f,n)=>f!=='pptx'&&(f!=='mp4'||n<=MAX_VIDEO_PREVIEW);
export const canImport=(f,n)=>['png','jpeg','mp4','wav'].includes(f)&&n<=MAX_IMPORT_BYTES;
const invalid=()=>new HttpError(400,'素材必须是实际有效的受支持文件容器','material_format_invalid');
export function materialFileMetadata(filename,format,size){
 if(!Object.hasOwn(CREATIVE_FORMATS,format))throw invalid();
 if(format!=='wav'){try{validateAssetFileName(filename,format);validateAssetSize(size,format);}catch(e){throw new HttpError(e.statusCode||400,'素材文件名、格式或大小无效','material_format_invalid');}return;}
 const name=plainAssetText(filename,120);if(name!==filename||/[\\/:<>*?"|]/.test(name)||name.startsWith('.')||name.endsWith('.')||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)||!name.toLowerCase().endsWith('.wav'))throw invalid();
 if(!Number.isSafeInteger(size)||size<46||size>CREATIVE_FORMATS.wav.max)throw new HttpError(size>CREATIVE_FORMATS.wav.max?413:400,'WAV素材文件大小无效','material_format_invalid');
}
export function validateMaterialFile(fd,format,size){
 if(format!=='wav'){try{return validateCourseAsset(fd,format,size);}catch{throw invalid();}}
 // Canonical RIFF PCM with a single fmt/data section, no arbitrary chunks,
 // extension, compressed codec, metadata or trailing bytes. Bounded decoding.
 const b=Buffer.alloc(44);if(fs.readSync(fd,b,0,b.length,0)!==44||b.toString('ascii',0,4)!=='RIFF'||b.readUInt32LE(4)!==size-8||
 b.toString('ascii',8,16)!=='WAVEfmt '||b.readUInt32LE(16)!==16||b.readUInt16LE(20)!==1||b.toString('ascii',36,40)!=='data'||b.readUInt32LE(40)!==size-44)throw invalid();
 const channels=b.readUInt16LE(22),rate=b.readUInt32LE(24),align=b.readUInt16LE(32);
 if(![1,2].includes(channels)||!Number.isInteger(rate)||rate<8000||rate>48000||b.readUInt16LE(34)!==16||align!==2*channels||b.readUInt32LE(28)!==rate*align||(size-44)%align!==0||(size-44)/align/rate>600)throw invalid();
 return 'audio/wav';
}
