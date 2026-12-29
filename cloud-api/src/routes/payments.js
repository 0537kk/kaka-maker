// All recharge operations go through the scoped payment state machine.
import {guard} from '../auth.js';
import {createPaymentManager,paymentStatusDto,listRechargeOrders} from '../payment-orders.js';
import {createRefundManager,listRefunds} from '../refund-orders.js';
export async function registerPaymentRoutes(app,{db,paymentFetchImpl}={}){
 const manager=createPaymentManager(db,{fetchImpl:paymentFetchImpl});
 for(const [scope,role] of [['org','org_admin'],['admin','platform_admin']]){
  const admin=scope==='admin',base='/api/'+scope+'/recharge-orders',read=guard(db,[role],'billing.read'),write=guard(db,[role],'billing.manage');
  app.get('/api/'+scope+'/payment/status',{preHandler:read},async(_req,reply)=>{reply.header('Cache-Control','no-store');return {data:paymentStatusDto(db)};});
  app.get(base,{preHandler:read},async(req,reply)=>{reply.header('Cache-Control','no-store');return listRechargeOrders(db,req,admin);});
  app.get(base+'/:id',{preHandler:read},async(req,reply)=>{reply.header('Cache-Control','no-store');return {data:manager.get(req,req.params.id,admin)};});
  if(!admin)app.post(base,{preHandler:write,bodyLimit:4096},async(req,reply)=>{
   reply.header('Cache-Control','no-store');const result=await manager.create(req,req.body);
   return reply.code(result.fresh?201:200).send({data:result.order});
  });
  app.post(base+'/:id/reconcile',{preHandler:write,bodyLimit:4096},async(req,reply)=>{reply.header('Cache-Control','no-store');return {data:await manager.reconcile(req,req.params.id,req.body??{},admin)};});
  app.post(base+'/:id/pay-simulate',{preHandler:write,bodyLimit:4096},async(req,reply)=>{reply.header('Cache-Control','no-store');return {data:manager.simulate(req,req.params.id,admin)};});
  app.post(base+'/:id/close',{preHandler:write,bodyLimit:4096},async(req,reply)=>{reply.header('Cache-Control','no-store');return {data:await manager.close(req,req.params.id,admin)};});
 }
 const refunds=createRefundManager(db,{fetchImpl:paymentFetchImpl});
 for(const [scope,role] of [['org','org_admin'],['admin','platform_admin']]){
  const admin=scope==='admin',base='/api/'+scope+'/refunds',read=guard(db,[role],'billing.read'),write=guard(db,[role],'billing.manage');
  app.get(base,{preHandler:read},async(req,reply)=>{reply.header('Cache-Control','no-store');return listRefunds(db,req,admin);});
  app.get(base+'/:id',{preHandler:read},async(req,reply)=>{reply.header('Cache-Control','no-store');return {data:refunds.get(req,req.params.id,admin)};});
  app.post(base+'/:id/reconcile',{preHandler:write,bodyLimit:4096},async(req,reply)=>{reply.header('Cache-Control','no-store');return {data:await refunds.reconcile(req,req.params.id,req.body??{},admin)};});
  if(admin){
   app.post(base+'/:id/approve',{preHandler:write,bodyLimit:4096},async(req,reply)=>{reply.header('Cache-Control','no-store');return {data:await refunds.approve(req,req.params.id,req.body)};});
   app.post(base+'/:id/reject',{preHandler:write,bodyLimit:4096},async(req,reply)=>{reply.header('Cache-Control','no-store');return {data:refunds.reject(req,req.params.id,req.body)};});
  }else{
   app.post('/api/org/recharge-orders/:id/refund-request',{preHandler:write,bodyLimit:4096},async(req,reply)=>{
    reply.header('Cache-Control','no-store');const result=refunds.request(req,req.params.id,req.body??{});return reply.code(result.fresh?201:200).send({data:result.data});
   });
  }
 }
 // Encapsulated parser only. The signature covers exact received bytes;
 // reserializing parsed JSON would invalidate legitimate notifications.
 await app.register(async instance=>{
  instance.removeContentTypeParser('application/json');
  instance.addContentTypeParser('application/json',{parseAs:'buffer',bodyLimit:1024*1024},(_req,body,done)=>done(null,body));
  instance.post('/api/payments/wechat/notify',{bodyLimit:1024*1024,logLevel:'silent'},async(req,reply)=>{
   try{
    if(!Buffer.isBuffer(req.body))return reply.code(400).send({code:'FAIL',message:'通知未确认'});
    await manager.notify(req.headers,req.body);return reply.code(204).send();
   }catch(e){
    // Never transmit/log provider notification contents, signatures, or
    // local account details. Non-success lets WeChat retry its notification.
    const status=Number(e?.statusCode);
    return reply.code(status>=400&&status<600?status:500).send({code:'FAIL',message:'通知未确认'});
   }
  });
  instance.post('/api/payments/wechat/refund-notify',{bodyLimit:1024*1024,logLevel:'silent'},async(req,reply)=>{
   try{
    if(!Buffer.isBuffer(req.body))return reply.code(400).send({code:'FAIL',message:'退款通知未确认'});
    await refunds.notify(req.headers,req.body);return reply.code(204).send();
   }catch(e){
    const status=Number(e?.statusCode);return reply.code(status>=400&&status<600?status:500).send({code:'FAIL',message:'退款通知未确认'});
   }
  });
 });
}
