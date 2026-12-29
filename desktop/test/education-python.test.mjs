import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn,spawnSync} from 'node:child_process';

const runnerPath=fileURLToPath(new URL('../electron/education-python.py',import.meta.url));
const python=[process.env.KAKA_TEST_PYTHON,'python3','python'].filter(Boolean).find(cmd=>spawnSync(cmd,['-I','-S','-B','--version'],{timeout:2000}).status===0);
const fixture=(t)=>{
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-education-python-'));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 return cwd;
};
function run(t,source,inputs=[],opts={}){
 const cwd=opts.cwd||fixture(t);
 const script=fs.readFileSync(runnerPath,'utf8');
 const frame=opts.frame??JSON.stringify({source})+'\n'+inputs.map(s=>s+'\n').join('');
 const result=spawnSync(python,['-I','-S','-B','-u','-c',script],{
  cwd,input:frame,encoding:'utf8',timeout:6000,maxBuffer:256*1024,
  env:{...(process.platform==='win32'?{SystemRoot:process.env.SystemRoot}:{}),PATH:process.env.PATH||'',KAKA_SYNTHETIC_HIDDEN:'should-not-be-readable'},
 });
 assert.equal(result.error,undefined,result.error?.message);
 return result;
}
const needsPython=python?{}:{skip:'本机无可执行 CPython；教学运行器专项需要真实 Python。'};
const ok=(r,out)=>{assert.equal(r.status,0,r.stderr);assert.equal(r.stdout,out);assert.equal(r.stderr,'');};
const refused=(r)=>{assert.equal(r.status,2,JSON.stringify(r));assert.match(r.stderr,/教学Python/);assert.doesNotMatch(r.stderr,/Traceback|File "<string>"|should-not-be-readable/);assert.ok(Buffer.byteLength(r.stdout)+Buffer.byteLength(r.stderr)<=64*1024);};
test('实际教学 Python 变量、输入逐行、基础数学、UTF8、列表索引和流程控制',needsPython,t=>{
 const source=[
  '名字 = input("姓名：")',
  'n = int(input("次数："))',
  'a = [3, 1, 2]',
  'a[1] += 4',
  'total = 0',
  'for i in range(n):',
  '    if i == 3:',
  '        continue',
  '    total += i',
  '    if i > 4:',
  '        break',
  'while total < 12:',
  '    total += 1',
  'if len(a) == 3 and a[1] > a[0]:',
  '    print(f"{名字}，结果", total, sorted(a), a[::-1], sep=" | ")',
  'else:',
  '    print("异常")',
 ].join('\n');
 ok(run(t,source,['小明','8']),'姓名：次数：小明，结果 | 12 | [2, 3, 5] | [2, 5, 3]\n');
});
test('真实递归受限教学函数、元组拆包和纯值内建',needsPython,t=>{
 const source=[
  'def fib(n):',
  '    if n <= 1:',
  '        return n',
  '    return fib(n - 1) + fib(n - 2)',
  'a, b = (3, 5)',
  'print(fib(8), sum([a,b]), min(a,b), max(a,b), round(3.14159,2))',
  'print(list(range(3)), tuple(zip([1,2],"ab")), list(enumerate("中文")), chr(65), ord("A"))',
  'print(all([True, 1]), any([False,0]), str(12), abs(-2), int("ff",16))',
 ].join('\n');
 ok(run(t,source),'21 8 3 5 3.14\n[0, 1, 2] ((1, \'a\'), (2, \'b\')) [(0, \'中\'), (1, \'文\')] A 65\nTrue False 12 2 255\n');
});
test('验证完整 AST，危险语句甚至在未走分支也先拒绝；合成文件永不写入',needsPython,t=>{
 const cwd=fixture(t),marker=path.join(cwd,'marker.txt');
 for(const source of [
  'print("before")\nif False:\n    import os',
  'open("marker.txt", "w").write("bad")',
  'import socket',
  'from subprocess import run',
  'print((1).__class__.__mro__)',
  '__import__("os")',
  'getattr("a", "upper")()',
  'eval("1+2")',
  'exec("print(1)")',
  'compile("print(1)","x","exec")',
  'globals()',
  'type(1)',
  'class A:\n    pass',
  'a = (lambda: 1)()',
  'print("a".upper())',
  'print("x".format())',
  'print([x for x in range(2)])',
  'try:\n    print(1)\nexcept:\n    pass',
  'def open(x):\n    return x\nprint(open(1))',
  'print(f"{1:999999999d}")',
  'print("before")\nif False:\n    unknown_function()',
 ]){
  const r=run(t,source,[],{cwd});
  refused(r);assert.equal(r.stdout,'',source);
 }
 assert.equal(fs.existsSync(marker),false);
});
test('拒绝整数、字符串、列表、递归、循环、嵌套别名和异常数值膨胀',needsPython,t=>{
 for(const source of [
  'print(2 ** 1000000000)',
  'print(1 << 1000000000)',
  'print("X" * 1000000000)',
  'print([0] * 1000000000)',
  'print(range(1000000000))',
  'print(float("nan"))',
  'print(int("9" * 4000))',
  'a = [0]\na[0] = a\nprint(a)',
  'a = [0] * 1024\nb = [a] * 1024\nprint(b)',
  'def f(n):\n    return f(n+1)\nf(0)',
  'while True:\n    pass',
  'print(1/0)',
  'print([1][99])',
 ])refused(run(t,source));
});
test('AST 节点、嵌套深度、源码字节、输入行及输出字节明确受限',needsPython,t=>{
 refused(run(t,'#'+'中'.repeat(6000)));
 refused(run(t,'x=0\n'.repeat(1200)));
 refused(run(t,'print('+'['.repeat(65)+'0'+']'.repeat(65)+')'));
 refused(run(t,'print(input())',['中'.repeat(1500)]));
 refused(run(t,'input()'));
 const r=run(t,'for i in range(200):\n    print("中" * 1000)');
 refused(r);assert.ok(Buffer.byteLength(r.stdout)>1000);
});
test('只接受一条严格 JSON 源码帧，禁止额外字段、重复键、无效 JSON 及缺换行',needsPython,t=>{
 for(const frame of [
  '{"source":"print(1)","other":true}\n',
  '{"source":"print(1)","source":"print(2)"}\n',
  '{"source":1}\n',
  '["print(1)"]\n',
  '{not json}\n',
  '{"source":"print(1)"}',
  ' '.repeat(130*1024)+'\n',
 ]){const r=run(t,'',[],{frame});refused(r);assert.equal(r.stdout,'');}
});

test('别名链的整体深度不可绕过值限制；受支持列表增量赋值保留正常共享语义',needsPython,t=>{
 const chain=['root = [None]','tail = root','for i in range(100):','    nxt = [None]','    tail[0] = nxt','    tail = nxt','print("should not finish")'].join('\n');
 refused(run(t,chain));
 ok(run(t,'a = [1]\nb = a\na += [2]\nb *= 2\nprint(a, b)'),'[1, 2, 1, 2] [1, 2, 1, 2]\n');
});

test('交互输入真正等待每个提示并即时刷新，不要求一次预输所有行',needsPython,async t=>{
 const cwd=fixture(t);
 const source='a=input("第一项：")\nb=input("第二项：")\nprint(a,b)';
 const script=fs.readFileSync(runnerPath,'utf8');
 const child=spawn(python,['-I','-S','-B','-u','-c',script],{cwd,stdio:['pipe','pipe','pipe'],env:{...(process.platform==='win32'?{SystemRoot:process.env.SystemRoot}:{}),PATH:process.env.PATH||''}});
 let stdout='',stderr='',first=false,second=false;
 child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
 child.stderr.on('data',x=>{stderr+=x;});
 child.stdout.on('data',x=>{
  stdout+=x;
  if(!first&&stdout.includes('第一项：')){first=true;child.stdin.write('甲\n');}
  if(first&&!second&&stdout.includes('第二项：')){second=true;child.stdin.end('乙\n');}
 });
 const status=await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{child.kill();reject(new Error('交互输入超时'));},3000);
  child.once('error',e=>{clearTimeout(timer);reject(e);});
  child.once('close',c=>{clearTimeout(timer);resolve(c);});
  child.stdin.write(JSON.stringify({source})+'\n');
 });
 assert.equal(status,0,stderr);assert.equal(first,true);assert.equal(second,true);
 assert.equal(stdout,'第一项：第二项：甲 乙\n');
});
