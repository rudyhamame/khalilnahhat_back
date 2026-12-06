const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {registerQuoteLifecycle}=require('./quote-lifecycle');
const core=require('./event-order');
const media=require('./vps-media');

// Exercise the real server middleware without starting providers or a database.
function adminAuth(user){
 const source=fs.readFileSync(require.resolve('./server'),'utf8');
 const start=source.indexOf('async function requireAdmin('),end=source.indexOf('async function requireAuth(',start);
 return vm.runInNewContext(source.slice(start,end)+';requireAdmin',{
  authFromRequest:async()=>user,isAdminUser:user=>Boolean(user?.isAdmin),
  accountSessions:{sessionActor:user=>({id:user._id,isAdmin:true})},
 });
}
const response=()=>({code:200,status(code){this.code=code;return this;},json(body){this.body=body;return this;}});

test('verified admin identity reaches the booking attachment check; clients cannot bypass file ownership',async t=>{
 t.mock.method(media,'enabled',()=>true);
 t.mock.method(media,'store',()=>({metadata:()=>({delivery:'authenticated',owners:['client']})}));
 const admin={_id:'admin',isAdmin:true};
 const req={headers:{authorization:'Bearer test-session'},params:{id:'booking'},body:{patches:[{path:'additional.notes',value:'Admin update'}],quoteRevision:0}};
 let allowed=false;
 await adminAuth(admin)(req,response(),()=>{allowed=true;});
 assert.equal(allowed,true);assert.equal(req.authUser,admin);assert.equal(req.user.isAdmin,true);
 const order=core.createEventOrder();
 Object.assign(order.customer,{firstName:'Client',lastName:'Test',email:'client@example.test',phone:'+14165550101',contactMethod:'email'});
 Object.assign(order.event,{type:'wedding',date:'2099-01-01',startTime:'18:00',endTime:'23:00',guestCount:50,venue:{name:'Hall',address:'1 St',city:'Toronto',country:'Canada'}});
 order.music.djRequested=true;order.services=['dj'];
 order.references.files=[{url:'https://res.cloudinary.com/demo/raw/authenticated/plan.pdf',name:'plan.pdf',comment:''}];
 const booking={userId:'client',status:require('./booking-journey').STATUS.PENDING,quoteRevision:0,order,event:{},items:[],payments:[],save:async()=>{booking.saved=true;}};
 let edit;
 registerQuoteLifecycle({post:(path,...handlers)=>{if(path.endsWith('/admin-order-edit'))edit=handlers.at(-1);}},{requireAuth:()=>{},requireAdmin:()=>{},Model:{findOne:async()=>booking},serialize:row=>row});
 const res=response();await edit(req,res);
 assert.equal(res.code,200,JSON.stringify(res.body));assert.equal(booking.saved,true);assert.equal(booking.order.additional.notes,'Admin update');assert.equal(booking.order.references.files.length,1);
 const {ownsBookingFiles}=require('./booking-file-links');
 assert.equal(ownsBookingFiles(order,{_id:'client'}),true);
 assert.equal(ownsBookingFiles(order,{_id:'other-client'}),false);
 assert.equal(ownsBookingFiles(order,undefined),false);
});
test('missing, non-admin and blocked sessions still fail admin authentication',async()=>{
 for(const user of [null,{_id:'client',isAdmin:false},{_id:'admin',isAdmin:true,isBlocked:true}]){
  const req={headers:{authorization:'Bearer test-session'}},res=response();let allowed=false;
  await adminAuth(user)(req,res,()=>{allowed=true;});
  assert.equal(res.code,401);assert.equal(allowed,false);assert.equal(req.authUser,undefined);
 }
});
