import {guard} from '../auth.js';
import {guardianSecureRequest} from './guardians.js';
import {createInputReview,listMediaReviews,getMediaReview,getMediaReviewContent,decideMediaReview,withdrawMediaReview,mediaPolicyStatus,configureMediaPolicy,expireMediaReviews} from '../student-media-review.js';
export async function registerStudentMediaReviewRoutes(app,{db}){
 const base='/api/org/media-reviews',secure=async(req,reply)=>{reply.header('Cache-Control','private, no-store, max-age=0').header('Pragma','no-cache');};
 const student=guard(db,['student'],'ai.use'),reader=guard(db,['student','org_admin']),admin=guard(db,['org_admin'],'student_protection.manage'),platform=guard(db,['platform_admin'],'ai.manage');
 const opts=who=>({onRequest:[secure,guardianSecureRequest,who],logLevel:'silent'});
 app.get(base+'/status',opts(student),async()=>({data:mediaPolicyStatus(db)}));
 app.get(base,opts(reader),async req=>listMediaReviews(db,req));
 app.post(base,{...opts(student),bodyLimit:8*1024*1024},async(req,reply)=>{const result=createInputReview(db,req);return reply.code(result.fresh?201:200).send({data:result.data});});
 app.get(base+'/:id',opts(reader),async req=>({data:getMediaReview(db,req,req.params.id)}));
 app.get(base+'/:id/content',opts(reader),async(req,reply)=>{
  const media=getMediaReviewContent(db,req,req.params.id);
  return reply.type(media.format==='png'?'image/png':'audio/wav').header('Content-Disposition','attachment; filename="review.'+media.format+'"').header('X-Content-SHA256',media.sha256).header('X-Content-Type-Options','nosniff').header('Referrer-Policy','no-referrer').header('Content-Security-Policy',"sandbox; default-src 'none'").send(media.bytes);
 });
 app.post(base+'/:id/decision',{...opts(admin),bodyLimit:1024},async req=>({data:decideMediaReview(db,req,req.params.id)}));
 app.post(base+'/:id/withdraw',{...opts(student),bodyLimit:1024},async req=>({data:withdrawMediaReview(db,req,req.params.id)}));
 app.get('/api/admin/student-media-policy',opts(platform),async()=>({data:mediaPolicyStatus(db)}));
 app.put('/api/admin/student-media-policy/:kind',{...opts(platform),bodyLimit:1024},async req=>({data:configureMediaPolicy(db,req,req.params.kind)}));
 let timer;
 app.addHook('onReady',async()=>{expireMediaReviews(db);timer=setInterval(()=>{try{expireMediaReviews(db);}catch{/* Access paths independently enforce expiry. */}},60000);timer.unref?.();});
 app.addHook('onClose',async()=>{if(timer)clearInterval(timer);});
}
