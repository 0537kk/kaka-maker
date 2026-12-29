// All recharge operations go through the scoped payment state machine.
import {guard} from '../auth.js';
import {createPaymentManager,paymentStatusDto,listRechargeOrders} from '../payment-orders.js';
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
 });
}
