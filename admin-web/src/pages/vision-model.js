// Vision understanding is distinct from image generation and from text chat.
// Positive capability is based on actual directory modality metadata only.
import {VISION_MODEL,independentModelRow,independentModelStatus,initialIndependentForm,buildIndependentBinding} from './code-model.js';
const list=value=>Array.isArray(value)?value:[];
const modalities=value=>list(value).map(v=>typeof v==='string'?v.toLowerCase().trim():'').filter(Boolean);
const idFormat=id=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(id);
export function visionCandidateKind(id,catalog){
 if(!idFormat(id))return 'invalid';
 const entry=list(catalog).find(m=>m?.id===id);
 if(!entry)return 'unknown';
 const inputs=modalities(entry.input_modalities),outputs=modalities(entry.output_modalities);
 const imageIn=inputs.some(v=>['image','images','image_url','image-url','image/png','image/jpeg','image/webp'].includes(v)),textOut=outputs.length>0&&outputs.every(v=>['text','string','text/plain'].includes(v));
 const task=[entry.domain,entry.task_type,entry.type].filter(v=>typeof v==='string').map(v=>v.toLowerCase().replace(/[_-]+/g,' ')).join(' ');
 const incompatibleTask=/(embedding|embed|rerank|moderation|speech synthesis|text to speech|(^|\W)asr(\W|$)|image generation|image editing|text to image|video generation|text to video|image to video|audio generation)/.test(task);
 // Legacy capability may itself have been inferred from a model name. It
 // cannot override the independent vision metadata in either direction.
 if(entry.vision_compatibility==='incompatible'||incompatibleTask||inputs.length&&!imageIn||outputs.length&&!textOut)return 'blocked';
 // A marketing name, a generic chat capability, or a bare claimed
 // compatibility flag cannot establish that this provider accepts images.
 if(imageIn&&textOut&&entry.vision_compatibility!=='unknown')return 'vision';
 return 'unknown';
}
export function visionCandidateOptions(catalog){
 const seen=new Set(),options=[];
 for(const entry of list(catalog)){
   const id=entry?.id;if(seen.has(id)||visionCandidateKind(id,catalog)!=='vision')continue;
   seen.add(id);options.push({value:id,label:id});
 }
 return options;
}
export function visionModelRow(models,config){return independentModelRow(models,config,VISION_MODEL);}
export function visionModelStatus(model,config){return independentModelStatus(model,config,VISION_MODEL);}
export function initialVisionForm(model,config){return initialIndependentForm(model,config,'doubao',visionCandidateOptions);}
const VISION_SPEC={name:VISION_MODEL,modality:'vision',label:'视觉模型',candidateKind:visionCandidateKind,confirmedField:'vision_compatibility_confirmed',confirmField:'confirm_vision_compatible',
 blockedError:'所选模型明确不支持图像输入 + 文本输出，不能作为视觉理解模型。',compatibilityError:'能力未知的模型必须确认 OpenAI Chat Completions 支持图片输入 + 文本输出；不能根据名称推断。'};
export function buildVisionBinding(args){return buildIndependentBinding(args,VISION_SPEC);}
