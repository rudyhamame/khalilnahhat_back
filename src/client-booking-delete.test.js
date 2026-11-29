const {test}=require('node:test');
const assert=require('node:assert/strict');
const {registerQuoteLifecycle,deleteBooking}=require('./quote-lifecycle');
function fixture(){
 let record={externalId:'booking',userId:'owner',payments:[]};const log=[],routes={};
 const auth=()=>{},admin=()=>{};
 registerQuoteLifecycle({post(path,...handlers){routes[path]={auth:handlers[0],handler:handlers.at(-1)};}},{requireAuth:auth,requireAdmin:admin,serialize:x=>x,Model:{findOne:async()=>record},deleteRequest:(sr,options)=>deleteBooking(sr,{EventBooking:{deleteOne:async()=>log.push('date')},Meeting:{updateMany:async()=>log.push('meeting')},remove:async()=>{log.push('delete');return {}; }},options)});
 const route=routes['/api/service-requests/:id/client-delete'];assert.equal(route.auth,auth);
 return {log,set record(value){record=value;},async call(body,owner='owner'){const response={code:200,status(code){this.code=code;return this;},json(body){this.body=body;return this;}};await route.handler({params:{id:'booking'},authUser:{_id:owner},body},response);return response;}};
}
test('client deletion requires explicit confirmation and booking ownership',async()=>{
 const f=fixture();assert.equal((await f.call({})).code,400);assert.equal((await f.call({confirmation:'DELETE'},'someone-else')).code,404);assert.deepEqual(f.log,[]);
 f.record=null;assert.equal((await f.call({confirmation:'DELETE'})).code,404);
});
test('an owner can delete an unpaid booking using the shared booking cleanup',async()=>{
 const f=fixture(),result=await f.call({confirmation:'DELETE'});assert.equal(result.code,200);assert.equal(result.body.deleted,true);assert.deepEqual(f.log,['date','meeting','delete']);
});
test('client deletion cannot bypass recorded-payment protection',async()=>{
 const f=fixture();f.record={externalId:'booking',userId:'owner',payments:[{amountCents:5000,voided:false}]};const result=await f.call({confirmation:'DELETE',includePayments:true});assert.equal(result.code,409);assert.equal(result.body.code,'HAS_PAYMENTS');assert.deepEqual(f.log,[]);
});
