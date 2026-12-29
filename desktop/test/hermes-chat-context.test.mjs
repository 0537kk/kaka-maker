import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const req=createRequire(import.meta.url);
const {HermesRuntime}=req('../electron/hermes-runtime.cjs');
test('Hermes每个 started/chunk/tool/done/error/cancel事件绑定原始请求/文件代际，而不是当前UI状态',async()=>{
 const events=[],rt=new HermesRuntime({engineRoot:'/fixture',overlayDir:'/fixture',userData:'/fixture',onEvent:e=>events.push(e)});
 rt.state='ready';rt.wsOpen=true;rt._rpc=async(method)=>method==='session.create'?{session_id:'session-fixture'}:{status:'streaming'};
 const context={epoch:7,generation:4,requestId:'new-dialog-request'};
 const result=await rt.submit({projectId:'p-fixture',projectPath:'/fixture/project',title:'合成项目',text:'用户明确指令',...context});
 assert.equal(result.ok,true);
 rt._onGatewayEvent({type:'message.delta',session_id:'session-fixture',payload:{text:'合成内容'}});
 rt._onGatewayEvent({type:'tool.complete',session_id:'session-fixture',payload:{name:'write_file',args:{path:'index.html'}}});
 rt._onGatewayEvent({type:'message.complete',session_id:'session-fixture',payload:{text:'合成完成'}});
 assert.deepEqual(events.map(e=>e.type),['started','chunk','tool','file','done']);
 for(const e of events){assert.equal(e.epoch,7);assert.equal(e.generation,4);assert.equal(e.requestId,'new-dialog-request');assert.equal(e.projectId,'p-fixture');assert.equal(e.task,result.taskId);}
 // A pre-task error must still be attributable to the exact requested turn.
 const second={epoch:7,generation:5,requestId:'another-request'};
 rt._rpc=async()=>{throw new Error('synthetic');};
 const failed=await rt.submit({projectId:'p-other',projectPath:'/fixture/other',title:'合成',text:'fixture',...second});
 assert.equal(failed.ok,false);const e=events.at(-1);assert.equal(e.type,'error');assert.equal(e.requestId,second.requestId);assert.equal(e.generation,5);
});
