import {guard} from '../auth.js';
import {tx} from '../db.js';
import {hasPermission} from '../permissions.js';
import {bad,forbidden,actorCurrent,sessionFor,sessionDto,listSessions,createSession,reschedule,cancelSession,changeRoster,linkMeeting,listLeaves,createLeave,reviewLeave,withdrawLeave,confirmAttendance,createMakeup} from '../academic-scheduling.js';
import {grantLessonCredits,listLedger,settleSession,listReports} from '../academic-ledger.js';
const noStore=async(req,reply)=>{
 reply.header('Cache-Control','no-store, max-age=0');
 if(process.env.NODE_ENV==='production'&&req.protocol!=='https')return reply.code(403).send({error:{code:'auth_https_required',message:'教务记录需要 HTTPS'}});
};
const id=req=>{const value=req.params.id;if(typeof value!=='string'||!/^[1-9]\d{0,14}$/.test(value)||!Number.isSafeInteger(Number(value)))throw bad();return Number(value);};
export function registerAcademicRoutes(app,db){
 const base='/api/org/academic';
 const all=guard(db,['org_admin','teacher','student']);
 const manage=guard(db,['org_admin'],'academic.manage');
 const attendance=guard(db,['org_admin','teacher'],'academic.attendance');
 const leaveRead=guard(db,['org_admin','student']);
 const student=guard(db,['student'],'academic.leave.request');
 const opts=preHandler=>({onRequest:noStore,preHandler,bodyLimit:128*1024,logLevel:'silent'});
 const read=(req)=>{if(!hasPermission(req.user,req.user.role==='student'?'academic.read_own':'academic.read'))throw forbidden();};
 const out=(reply,r)=>reply.code(r.replay?200:201).send({data:r.data});
 const modify=(req,fn)=>tx(db,()=>{actorCurrent(db,req);return fn();});
 app.get(base+'/sessions',opts(all),req=>{read(req);return listSessions(db,req);});
 app.get(base+'/sessions/:id',opts(all),req=>{read(req);return {data:sessionDto(db,req,sessionFor(db,req,id(req)),{detail:true})};});
 app.post(base+'/sessions',opts(manage),(req,reply)=>out(reply,modify(req,()=>createSession(db,req,req.body))));
 for(const [path,fn,gate] of [['reschedule',reschedule,manage],['cancel',cancelSession,manage],['roster',changeRoster,manage],['link-meeting',linkMeeting,attendance]]){
  app.post(base+'/sessions/:id/'+path,opts(gate),req=>({data:modify(req,()=>fn(db,req,sessionFor(db,req,id(req)),req.body))}));
 }
 app.get(base+'/leaves',opts(leaveRead),req=>{read(req);return listLeaves(db,req);});
 app.post(base+'/sessions/:id/leaves',opts(student),(req,reply)=>out(reply,modify(req,()=>createLeave(db,req,sessionFor(db,req,id(req)),req.body))));
 app.post(base+'/leaves/:id/review',opts(manage),req=>({data:modify(req,()=>reviewLeave(db,req,id(req),req.body))}));
 app.post(base+'/leaves/:id/withdraw',opts(student),req=>({data:modify(req,()=>withdrawLeave(db,req,id(req),req.body))}));
 app.put(base+'/sessions/:id/attendance',opts(attendance),req=>({data:modify(req,()=>confirmAttendance(db,req,sessionFor(db,req,id(req)),req.body))}));
 app.post(base+'/sessions/:id/settle',opts(manage),req=>({data:modify(req,()=>settleSession(db,req,sessionFor(db,req,id(req)),req.body))}));
 app.post(base+'/sessions/:id/makeup',opts(manage),(req,reply)=>out(reply,modify(req,()=>createMakeup(db,req,sessionFor(db,req,id(req)),req.body))));
 app.get(base+'/lesson-credits/ledger',opts(leaveRead),req=>{read(req);return listLedger(db,req);});
 app.post(base+'/lesson-credits/grants',opts(manage),(req,reply)=>out(reply,modify(req,()=>grantLessonCredits(db,req,req.body))));
 app.get(base+'/reports',opts(all),req=>{read(req);return listReports(db,req);});
}
