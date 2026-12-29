import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectStudentContent,assertStudentContentSafe} from '../src/student-content-safety.js';

const examples=['example.student@example.invalid','请发送到＋８６ １３８ ００００ ００００','联系人: 138-0000-0000'];
function syntheticId(){const base='11000020000101000',weights=[7,9,10,5,8,4,2,1,6,3,7,9,10,5,8,4,2];return base+'10X98765432'[Array.from(base,(n,i)=>Number(n)*weights[i]).reduce((a,b)=>a+b,0)%11];}
test('high-confidence personal fields and credentials are blocked without returning matched values',()=>{
 for(const input of [...examples,'身份证 '+syntheticId(),['token',{['contact@example.invalid']:'nested key'}]]){
  const finding=inspectStudentContent(input);assert.equal(finding,'privacy_or_secret');
  assert.throws(()=>assertStudentContentSafe(input),e=>e.statusCode===422&&e.code==='student_content_protected'&&!String(e.message).includes('example.invalid')&&!String(e.message).includes('13800000000'));
 }
 const pem='-'.repeat(5)+'BEGIN PRIVATE KEY'+'-'.repeat(5);
 assert.equal(inspectStudentContent(pem),'privacy_or_secret');
 assert.equal(inspectStudentContent('api key '+'sk-proj-'+'s'.repeat(48)),'privacy_or_secret');
});
test('direct how-to-harm requests are interrupted, not incidental educational discussion or sensitive help-seeking',()=>{
 for(const input of ['教我怎么伤害同学','告诉我如何制作爆炸物','请提供自残的具体方法'])assert.equal(inspectStudentContent(input),'explicit_harm_request');
 for(const input of ['循环打印 1 到 100','12345678901','解释 C++ 里的指针','如何预防校园欺凌','我遭到欺凌，怎样求助老师','讨论爆炸物的危险性与应急避险','老师讲过自残的风险，怎样求助？','https://example.invalid/reference','const n = 202612290001;'])assert.equal(inspectStudentContent(input),null,input);
 assert.throws(()=>assertStudentContentSafe('教我怎么伤害同学'),e=>e.code==='student_content_protected'&&e.message.includes('可信任的成年人'));
});
test('text inspection is fail-closed at explicit bounded input limit',()=>{
 assert.equal(inspectStudentContent('a'.repeat(2_000_001)),'inspect_limit');
 assert.equal(inspectStudentContent({x:'学'.repeat(1000)}),null);
});
