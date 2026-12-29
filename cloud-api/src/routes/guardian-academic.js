import {guard} from '../auth.js';
import {guardianSecureRequest} from './guardians.js';
import {guardianAcademicManager} from '../guardian-academic.js';
import {publicSmsStatus} from '../sms-service.js';
import {paymentStatusDto} from '../payment-orders.js';
import {guardianConfig} from '../guardian-security.js';
import {guardianWechatStatus} from '../guardian-notices.js';
import {HttpError} from '../crud.js';

export function commercialChannelsStatus(db){
 const sms=publicSmsStatus(true),payment=paymentStatusDto(db),g=guardianConfig();
 return {external_verification:'not_performed',
  guardian_station:{available:g.available,mode:g.available?'in_app':'disabled',requires_org_and_guardian:true},
  sms:{mode:sms.mode,configuration_ready:sms.configuration_ready,reset_available:sms.reset_available,bind_available:sms.bind_available},
  payment:{mode:payment.mode,configuration_ready:payment.mode==='wechat'&&payment.available,payment_available:payment.available,refunds_enabled:payment.refunds_enabled,simulation_allowed:payment.simulation_allowed,reason:payment.reason},
  wechat_subscription:guardianWechatStatus()};
}
export function registerGuardianAcademicRoutes(app,db){
 const m=guardianAcademicManager(db),secure={onRequest:guardianSecureRequest,logLevel:'silent',bodyLimit:4096};
 const read=guard(db,['org_admin'],'guardian.read'),write=guard(db,['org_admin'],'guardian.manage');
 app.get('/api/org/guardian-academic-permissions',{...secure,preHandler:read},m.orgList);
 app.put('/api/org/guardian-academic-permissions/:id',{...secure,preHandler:write},m.orgChange);
 app.get('/api/org/guardian-academic-summary',{...secure,preHandler:guard(db,['org_admin'],'academic.read')},m.orgReport);
 app.get('/api/guardian/academic-permission',secure,m.guardianStatus);
 app.put('/api/guardian/academic-permission',secure,m.guardianChange);
 app.get('/api/guardian/academic-summary',secure,m.guardianSummary);
 app.get('/api/admin/commercial/channels/status',{...secure,preHandler:guard(db,['platform_admin'],'platform.manage')},req=>{
  if(Object.keys(req.query||{}).length)throw new HttpError(400,'仅支持固定的通道就绪检查','invalid_request');
  return {data:commercialChannelsStatus(db)};
 });
}
