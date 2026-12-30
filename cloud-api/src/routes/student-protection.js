import {guard} from '../auth.js';
import {secureInstitutionRequest} from '../institution-security.js';
import {createStudentProtectionManager} from '../student-protection.js';
import {listStudentContentEvents,acknowledgeStudentContentEvent} from '../student-content-events.js';
export async function registerStudentProtectionRoutes(app,{db}){
 const m=createStudentProtectionManager(db),base='/api/org/student-protection';
 const opts={onRequest:secureInstitutionRequest,logLevel:'silent'};
 const eventsGuard=guard(db,['org_admin'],'student_protection.manage');
 const eventOpts={...opts,preHandler:eventsGuard};
 app.get('/api/org/student-content-events',eventOpts,async req=>listStudentContentEvents(db,req));
 app.post('/api/org/student-content-events/:id/acknowledge',{...eventOpts,bodyLimit:1024},async req=>({data:acknowledgeStudentContentEvent(db,req,req.params.id)}));
 app.get(base,{...opts,preHandler:guard(db,['org_admin'],'student_protection.read')},async req=>({data:m.orgGet(req)}));
 app.post(base+'/:studentId/consent',{...opts,preHandler:guard(db,['org_admin'],'student_protection.manage'),bodyLimit:4096},async req=>({data:m.change(req,req.params.studentId,req.body)}));
 app.get(base+'/me',{...opts,preHandler:guard(db,['student'],'student_protection.read')},async req=>({data:m.studentGet(req)}));
}
