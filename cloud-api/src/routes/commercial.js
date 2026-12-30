import {guard} from '../auth.js';
import {secureInstitutionRequest} from '../institution-security.js';
import {publicSmsStatus} from '../sms-service.js';
import {paymentStatusDto} from '../payment-orders.js';
import {HttpError} from '../crud.js';

// Real deployment configuration, not a claim of verified external delivery.
// SMS and Native payment/refunds remain independent, unchanged channels.
export function commercialChannelsStatus(db){
 const sms=publicSmsStatus(true),payment=paymentStatusDto(db);
 return {external_verification:'not_performed',
  sms:{mode:sms.mode,configuration_ready:sms.configuration_ready,reset_available:sms.reset_available,bind_available:sms.bind_available},
  payment:{mode:payment.mode,configuration_ready:payment.mode==='wechat'&&payment.available,payment_available:payment.available,refunds_enabled:payment.refunds_enabled,simulation_allowed:payment.simulation_allowed,reason:payment.reason}};
}
export function registerCommercialRoutes(app,db){
 app.get('/api/admin/commercial/channels/status',{onRequest:secureInstitutionRequest,logLevel:'silent',bodyLimit:4096,preHandler:guard(db,['platform_admin'],'platform.manage')},req=>{
  if(Object.keys(req.query||{}).length)throw new HttpError(400,'仅支持固定的通道就绪检查','invalid_request');
  return {data:commercialChannelsStatus(db)};
 });
}
