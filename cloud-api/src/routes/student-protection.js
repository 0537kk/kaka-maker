import {guard} from '../auth.js';
import {guardianSecureRequest} from './guardians.js';
import {requireGuardianSession} from '../guardian-accounts.js';
import {createStudentProtectionManager} from '../student-protection.js';
import {tx} from '../db.js';
import {listStudentContentEvents,acknowledgeStudentContentEvent} from '../student-content-events.js';
export async function registerStudentProtectionRoutes(app,{db}){
 const m=createStudentProtectionManager(db),base='/api/org/student-protection';
 const secure=async(req,reply)=>{reply.header('Cache-Control','private, no-store, max-age=0').header('Pragma','no-cache');};
 const opts={onRequest:secure,logLevel:'silent'};
 const eventsGuard=guard(db,['org_admin'],'student_protection.manage');
 const eventOpts={onRequest:[secure,guardianSecureRequest],preHandler:eventsGuard,logLevel:'silent'};
 app.get('/api/org/student-content-events',eventOpts,async req=>listStudentContentEvents(db,req));
 app.post('/api/org/student-content-events/:id/acknowledge',{...eventOpts,bodyLimit:1024},async req=>({data:acknowledgeStudentContentEvent(db,req,req.params.id)}));
 app.get(base,{...opts,preHandler:guard(db,['org_admin'],'student_protection.read')},async req=>({data:m.orgGet(req)}));
 app.post(base+'/:studentId/consent',{...opts,preHandler:guard(db,['org_admin'],'student_protection.manage'),bodyLimit:4096},async req=>({data:m.change(req,req.params.studentId,req.body)}));
 app.get(base+'/me',{...opts,preHandler:guard(db,['student'],'student_protection.read')},async req=>({data:m.studentGet(req)}));
 app.get('/api/guardian/student-protection',{onRequest:guardianSecureRequest,logLevel:'silent'},async req=>tx(db,()=>{
  const p=requireGuardianSession(db,req);return {data:m.guardianGet(p.link.org_id,p.link.student_id)};
 }));
}
