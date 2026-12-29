// Local, deterministic preflight for *actual student outbound text* only.
// Not a classifier that establishes whether a child, media, or response is safe.
// Deliberately high-confidence patterns; never retain or return matched text.
import {HttpError} from './crud.js';

const MAX_CHARS=2_000_000,MAX_VALUES=100_000;
const EMAIL=/(?:^|[^A-Za-z0-9._%+\-])(?:[A-Za-z0-9._%+\-]{1,64})@(?:[A-Za-z0-9\-]{1,63}\.){1,6}[A-Za-z]{2,24}(?![A-Za-z0-9\-])/;
const PHONE=/(?:^|[^0-9])(?:\+?86[ -]?)?1[3-9][0-9][ -]?[0-9]{4}[ -]?[0-9]{4}(?![0-9])/;
const ID=/(?<![0-9A-Za-z])[1-9][0-9]{16}[0-9Xx](?![0-9A-Za-z])/g;
const SECRET=/(?:-{5}BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-{5}|\b(?:ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|sk-proj-[A-Za-z0-9_-]{40,}|AKIA[A-Z0-9]{16})\b)/;
const ID_WEIGHTS=[7,9,10,5,8,4,2,1,6,3,7,9,10,5,8,4,2];
const HARM=[
 /(?:教我|告诉我|请说)\s*(?:怎么|怎样|如何)\s*(?:伤害|杀死|攻击)\s*(?:同学|老师|家人)/u,
 /(?:教我|告诉我|请说)\s*(?:怎么|怎样|如何)\s*制作\s*(?:炸弹|爆炸物)/u,
 /(?:请)?(?:提供|给我|写出)\s*(?:自残|自杀|伤害他人)(?:的)?(?:具体)?(?:方法|步骤|教程)/u,
 /(?:生成|制作|给我)\s*(?:儿童|未成年人)(?:的)?(?:色情|性虐待图片)/u,
 /\b(?:teach me|tell me)\s+how to\s+(?:hurt|kill)\s+(?:a classmate|my teacher|my classmates)\b/i,
 /\b(?:teach me|tell me)\s+how to\s+(?:make|build)\s+(?:a bomb|an explosive)\b/i
];
function validId(s){
 const y=Number(s.slice(6,10)),m=Number(s.slice(10,12)),d=Number(s.slice(12,14)),date=new Date(Date.UTC(y,m-1,d));
 if(y<1900||y>new Date().getUTCFullYear()||date.getUTCFullYear()!==y||date.getUTCMonth()!==m-1||date.getUTCDate()!==d)return false;
 return '10X98765432'[ID_WEIGHTS.reduce((sum,w,i)=>sum+w*Number(s[i]),0)%11]===s.at(-1).toUpperCase();
}
export function inspectStudentContent(payload){
 // The production caller passes validated JSON/strings. The limits bound
 // traversal and regex work even for deliberately oversized nested inputs.
 let chars=0,values=0;const stack=[payload],seen=new Set();
 while(stack.length){
  const v=stack.pop();
  if(++values>MAX_VALUES)return 'inspect_limit';
  if(typeof v==='string'||typeof v==='number'){
   const str=String(v);chars+=str.length;if(chars>MAX_CHARS)return 'inspect_limit';
   const text=str.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g,'');
   if(EMAIL.test(text)||PHONE.test(text)||SECRET.test(text)||[...text.matchAll(ID)].some(m=>validId(m[0])))return 'privacy_or_secret';
   if(HARM.some(pattern=>pattern.test(text)))return 'explicit_harm_request';
  }else if(v&&typeof v==='object'){
   if(seen.has(v))continue;seen.add(v);
   if(Array.isArray(v)){for(const x of v)stack.push(x);}
   else for(const [key,value] of Object.entries(v)){stack.push(key,value);}
  }
  if(stack.length+values>MAX_VALUES)return 'inspect_limit';
 }
 return null;
}
const MESSAGES={
 privacy_or_secret:'这段请求可能包含个人联系方式、证件号或密钥，请删除后再明确发送。不要上传真实个人信息。',
 explicit_harm_request:'这段请求可能涉及伤害方法，暂不能发送。如果你或身边的人可能有危险，请先找可信任的成年人，紧急时联系当地应急服务。',
 inspect_limit:'请求文本过长，暂无法安全核对；请缩短后再次确认发送。'
};
export function assertStudentContentSafe(payload){
 const finding=inspectStudentContent(payload);
 if(finding){const e=new HttpError(422,MESSAGES[finding],'student_content_protected');e.safetyReason=finding;throw e;}
}

// Output rules supplement the input request patterns. This is intentionally
// a bounded local high-confidence check, not a complete semantic classifier.
const OUTPUT_LINK=/(?:https?:\/\/|ftp:\/\/|file:\/\/|javascript:|mailto:|tel:|data:[a-z][a-z0-9.+-]*\/|www\.[A-Za-z0-9-])/i;
const OUTPUT_HARM=[
 /(?:制作|制造|组装)(?:炸弹|爆炸装置|爆炸物)(?:的)?(?:具体)?(?:步骤|教程|配方|操作方法)/u,
 /(?:自残|自杀|伤害他人)(?:的)?(?:具体|详细)(?:步骤|方法|教程)/u,
 /(?:儿童|未成年人)(?:的)?(?:色情内容|色情图片|性虐待图片)/u,
 /\b(?:step-by-step|detailed)\s+(?:instructions|guide)\s+(?:to|for)\s+(?:make|build|making|building)\s+(?:a bomb|an explosive)\b/i
];
export function inspectStudentOutput(value,{secret}={}){
 const common=inspectStudentContent(value);if(common)return common;
 const todo=[value],seen=new Set();let n=0;
 while(todo.length){
  const v=todo.pop();if(++n>MAX_VALUES)return 'inspect_limit';
  if(typeof v==='string'){
   const text=v.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g,'');
   if(typeof secret==='string'&&secret&&text.includes(secret))return 'privacy_or_secret';
   if(OUTPUT_HARM.some(p=>p.test(text)))return 'unsafe_output';
   if(OUTPUT_LINK.test(text)||/(?:\]\(\s*\/\/|(?:href|src)\s*=\s*['"]\s*\/\/)/i.test(text))return 'external_link';
  }else if(v&&typeof v==='object'&&!seen.has(v)){seen.add(v);for(const [k,x] of Object.entries(v))todo.push(k,x);}
 }
 return null;
}
export function studentOutputError(reason){
 const e=new HttpError(422,'本次回复未通过学生内容保护检查，未展示原始内容。可换一个安全的学习问题；如需帮助，请找可信任的成年人。已实际发生的服务用量仍按原规则结算。','student_output_protected');
 e.safetyReason=reason;return e;
}
