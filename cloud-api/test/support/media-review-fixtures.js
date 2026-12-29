// Synthetic fixtures explicitly request and approve exact media through the
// actual API; no production bypass or implicit consent. Legacy video receipt
// constructs the same metered records left by the earlier accepted protocol.
import {randomUUID} from 'node:crypto';
import {insertRow,run,tx,addPoints,now} from '../../src/db.js';
export async function approveSyntheticMedia(call,student,admin,operation,body,scope){
 const payload={operation,request_id:randomUUID(),confirmed_org_review:true,...(operation==='vision_input'?{image_data_uri:body.image_data_uri,question:body.question}:{audio_data_uri:body.audio_data_uri}),...(scope?.meeting_id?{meeting_id:scope.meeting_id}:{})};
 const created=(await call(student,'POST','/api/org/media-reviews',payload,201,scope)).data;
 const review=(await call(admin,'POST','/api/org/media-reviews/'+created.id+'/decision',{revision:created.revision,decision:'approved',confirm:true},200)).data;
 return {...body,review_id:review.id};
}
export function legacyAcceptedSyntheticVideo(db,{org,user,taskId,points,upstreamModel,meetingId=null}){
 return tx(db,()=>{
  const at=now(),id=insertRow(db,'ai_media_jobs',{org_id:org,user_id:user,provider:'doubao',model_name:'kaka-video',upstream_model:upstreamModel,upstream_task_id:taskId,status:'submitted',points,settled:1,refunded:0,created_at:at,updated_at:at});
  const balance=addPoints(db,org,{userId:user,kind:'ai_usage',points:-points,note:'Synthetic historical accepted video',refType:'ai_video',refId:null});
  const usage=insertRow(db,'usage_records',{org_id:org,user_id:user,meeting_id:meetingId,model:'kaka-video',modality:'video',points,input_tokens:0,output_tokens:0,upstream_cost:0,source:'doubao',detail:JSON.stringify({job_id:id,video_task_status:'submitted'}),created_at:at});
  run(db,'UPDATE ai_media_jobs SET usage_id=?,balance_points=? WHERE id=?',[usage,balance,id]);return id;
 });
}
