import test from 'node:test';
import assert from 'node:assert/strict';
import {canAccessRoute} from '../src/permissions.js';
import {knowledgeAccess,normalizeLibrary,normalizeDocument,initialLibraryForm,buildLibraryPayload,buildDocumentPayload,buildPreviewPayload,normalizePreview,libraryListPath,documentsListPath} from '../src/pages/knowledge-manager.js';
const admin={id:1,role:'platform_admin',status:'active',org_id:null,capabilities:['knowledge.manage','material.manage']};
const org={id:2,role:'org_admin',status:'active',org_id:7,org:{id:7,status:'active'},capabilities:['knowledge.manage']};
const own={id:3,org_id:7,name:'机构库',description:'教学内容',status:'published',agent_enabled:1,student_visible:0,doc_count:12,can_edit:true};
const global={...own,id:4,org_id:null,name:'平台库',can_edit:false};
test('knowledge management routes are explicit and role-scoped; own writable, global read-only, foreign rejected',()=>{
 assert.equal(canAccessRoute(admin,'/admin/knowledge-bases'),true);
 assert.equal(canAccessRoute(org,'/org/knowledge-bases'),true);
 assert.equal(canAccessRoute(org,'/admin/knowledge-bases'),false);
 assert.equal(canAccessRoute({...org,capabilities:['material.read']},'/org/knowledge-bases'),false);
 assert.equal(knowledgeAccess({...org,role:'teacher'},'org'),false);
 assert.equal(knowledgeAccess({...org,org:{id:8,status:'active'}},'org'),false);
 assert.equal(normalizeLibrary(org,'org',own).canEdit,true);
 const shared=normalizeLibrary(org,'org',{...global,can_edit:true});assert.equal(shared.canEdit,false);assert.equal(shared.canReadDocs,true);
 assert.equal(normalizeLibrary(org,'org',{...global,agent_enabled:0}).canReadDocs,false);
 assert.equal(normalizeLibrary(org,'org',{...global,status:'draft'}),null);
 assert.equal(normalizeLibrary(org,'org',{...own,org_id:8}),null);
 assert.equal(normalizeLibrary(admin,'admin',{...own,can_edit:true}).docCount,12);
});
test('new or historical library defaults deny AI and students, explicit student confirmation required only with published and AI on',()=>{
 const f=initialLibraryForm(null,'org');
 assert.equal(f.status,'draft');assert.equal(f.agentEnabled,false);assert.equal(f.studentVisible,false);
 const historical=normalizeLibrary(admin,'admin',{...own,agent_enabled:undefined,student_visible:undefined});
 assert.equal(historical.agentEnabled,false);assert.equal(historical.studentVisible,false);
 assert.deepEqual(buildLibraryPayload({user:org,scope:'org',form:{...f,name:'  新库  ',description:'纯文本'}}),
 {name:'新库',description:'纯文本',status:'draft',agent_enabled:false,student_visible:false});
 const safe={...f,name:'知识',status:'published',agentEnabled:true,studentVisible:true,confirmSafe:true};
 assert.deepEqual(buildLibraryPayload({user:admin,scope:'admin',form:{...safe,orgId:'7'},orgs:[{id:7}]}),
 {name:'知识',description:'',status:'published',agent_enabled:true,student_visible:true,confirm_student_safe:true,org_id:7});
 assert.throws(()=>buildLibraryPayload({user:org,scope:'org',form:{...safe,confirmSafe:false}}),/确认/);
 assert.throws(()=>buildLibraryPayload({user:org,scope:'org',form:{...safe,agentEnabled:false}}),/发布|检索/);
 const existing=normalizeLibrary(org,'org',own);assert.equal(buildLibraryPayload({user:org,scope:'org',library:existing,form:{...safe,orgId:'8'}}).org_id,undefined);
 assert.throws(()=>buildLibraryPayload({user:org,scope:'org',library:normalizeLibrary(org,'org',global),form:safe}),/权限|只读/);
});
test('doc payload cannot alter owner or count; student-visible edits need explicit confirmation to retain visibility; public docs read-only',()=>{
 const visible=normalizeLibrary(org,'org',{...own,student_visible:1});
 const d=normalizeDocument(visible,{id:9,kb_id:3,title:'安全',content:'<script>alert(1)</script>',can_edit:true,private:'secret'});
 assert.equal(d.content,'<script>alert(1)</script>');assert.equal(d.private,undefined);
 assert.deepEqual(buildDocumentPayload({library:visible,form:{title:'文档',content:'内容',confirmSafe:false}}),{kb_id:3,title:'文档',content:'内容'});
 assert.deepEqual(buildDocumentPayload({library:visible,doc:d,form:{title:'修改',content:'新正文',confirmSafe:true}}),{title:'修改',content:'新正文',confirm_student_safe:true});
 assert.equal(normalizeDocument(visible,{id:9,kb_id:999,title:'错库',content:'secret'}),null);
 const shared=normalizeLibrary(org,'org',global);
 assert.equal(normalizeDocument(shared,{id:10,kb_id:4,title:'公共',content:'文本',can_edit:true}).canEdit,false);
 assert.throws(()=>buildDocumentPayload({library:shared,form:{title:'越权',content:'禁止'}}),/只读|权限/);
});
test('retrieval preview explicitly uses selected eligible library and audience; results preserve actual bounded text sources only',()=>{
 const eligible=normalizeLibrary(org,'org',own);
 assert.deepEqual(buildPreviewPayload(eligible,'  人工智能  ','teacher'),{query:'人工智能',kb_ids:[3],audience:'teacher',limit:5});
 assert.throws(()=>buildPreviewPayload(eligible,'问题','student'),/学生/);
 assert.throws(()=>buildPreviewPayload({...eligible,agentEnabled:false},'问题','teacher'),/发布|检索/);
 const r=normalizePreview(eligible,{data:{query:'人工智能',method:'keyword-bigram',limit:5,truncated:false,results:[
 {kb_id:3,kb_name:'机构库',doc_id:8,doc_title:'源文档',excerpt:'实际片段',start:1,end:5,score:2,content_hash:'hashA',excerpt_hash:'hashB',ref:{kb_id:3,doc_id:8,start:1,end:5,content_hash:'hashA',excerpt_hash:'hashB'}},
 {kb_id:99,doc_id:9,doc_title:'错库',excerpt:'secret',start:0,end:6}]}},'人工智能');
 assert.equal(r.method,'keyword-bigram');assert.equal(r.results.length,1);assert.equal(r.results[0].excerpt,'实际片段');assert.equal(r.results[0].docId,8);
 assert.equal(libraryListPath('org',{page:2,status:'draft',q:'A&B'}).startsWith('/org/knowledge-bases?'),true);
 assert.equal(documentsListPath('admin',3,2),'/admin/knowledge-docs?kb_id=3&page=2&page_size=50');
});
