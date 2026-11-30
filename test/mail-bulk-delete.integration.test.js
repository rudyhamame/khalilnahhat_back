const {test}=require('node:test');
const assert=require('node:assert/strict');
const mongoose=require('mongoose');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const net=require('node:net');
const {spawn}=require('node:child_process');
const express=require('express');
const {BOOKINGS}=require('../src/mail/constants');

test('bulk mail actions are folder-scoped, recoverable until Trash is emptied, and update quota atomically',{timeout:90000},async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'echo-mail-bulk-qa-'));
 const port=await new Promise(resolve=>{const socket=net.createServer();socket.listen(0,'127.0.0.1',()=>{const port=socket.address().port;socket.close(()=>resolve(port));});});
 const mongo=spawn('mongod',['--bind_ip','127.0.0.1','--port',String(port),'--replSet','mailBulkQA','--dbpath',directory,'--logpath',path.join(directory,'mongo.log')],{stdio:'ignore'});
 let server;
 t.after(async()=>{if(server)await new Promise(resolve=>server.close(resolve));await mongoose.disconnect();if(mongo.exitCode===null){mongo.kill('SIGTERM');await new Promise(resolve=>mongo.once('exit',resolve));}await fs.rm(directory,{recursive:true,force:true});});
 for(let attempt=0;attempt<60;attempt++){
  try{await mongoose.connect(`mongodb://127.0.0.1:${port}/echo_isolated_mail_bulk?directConnection=true`,{serverSelectionTimeoutMS:300});break;}catch{await new Promise(resolve=>setTimeout(resolve,100));}
 }
 assert.equal(mongoose.connection.db.databaseName,'echo_isolated_mail_bulk');
 await mongoose.connection.db.admin().command({replSetInitiate:{_id:'mailBulkQA',members:[{_id:0,host:`127.0.0.1:${port}`}]}});
 for(let attempt=0;attempt<100;attempt++){if((await mongoose.connection.db.admin().command({hello:1})).isWritablePrimary)break;await new Promise(resolve=>setTimeout(resolve,100));}
 const {createCloudflareMail}=require('../src/mail/service');
 const {registerDomainMail}=require('../src/mail/routes');
 const Message=mongoose.model('DomainInboxMessage'),Quota=mongoose.model('DomainMailQuota');
 await Promise.all([Message.init(),Quota.init()]);
 const rows=await Message.insertMany([
  ...Array.from({length:125},()=>({mailbox:BOOKINGS,folder:'1',state:'received',bytes:10,subject:'ISOLATED QA'})),
  ...Array.from({length:5},()=>({mailbox:BOOKINGS,folder:'2',state:'sent',bytes:10})),
  ...Array.from({length:4},()=>({mailbox:BOOKINGS,folder:'3',state:'received',bytes:10})),
  {mailbox:BOOKINGS,folder:'1',state:'pending',bytes:10},{mailbox:BOOKINGS,folder:'3',state:'pending',bytes:10},
  ...Array.from({length:5},()=>({mailbox:'other@qa.invalid',folder:'3',state:'received',bytes:10})),
 ]);
 await Quota.create({_id:BOOKINGS,bytes:1360});
 const app=express();app.use(express.json());
 registerDomainMail(app,{service:createCloudflareMail({env:{},fetchImpl:()=>assert.fail('No real mail request')}),requireAdmin:(req,res,next)=>req.headers.authorization==='Bearer isolated-admin'?next():res.sendStatus(401)});
 server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 const call=async(route,method,body,expected=200,authorized=true)=>{
  const response=await fetch(`http://127.0.0.1:${server.address().port}/api/admin/mail${route}`,{method,headers:{'Content-Type':'application/json',...(authorized?{Authorization:'Bearer isolated-admin'}:{})},body:JSON.stringify(body)});
  assert.equal(response.status,expected,route);return response.json().catch(()=>({}));
 };
 await call('/folders/1/trash','POST',{confirmation:'MOVE_ALL_TO_TRASH'},401,false);
 await call('/folders/1/trash','POST',{},400);
 await call('/trash','DELETE',{},400);
 await call('/folders/3/trash','POST',{confirmation:'MOVE_ALL_TO_TRASH'},400);
 assert.equal(await Message.countDocuments(),141);
 const moved=await call('/folders/1/trash','POST',{confirmation:'MOVE_ALL_TO_TRASH'});
 assert.equal(moved.moved,125);assert.equal(moved.confirmed,true);
 assert.equal(await Message.countDocuments({mailbox:BOOKINGS,folder:'1'}),1);
 assert.equal((await Quota.findById(BOOKINGS)).bytes,1360);
 assert.equal((await Message.findById(rows[0]._id)).previousFolder,'1');
 await call(`/messages/${rows[0]._id}/move`,'POST',{fromFolderId:'3',folderId:'1'});
 const emptied=await call('/trash','DELETE',{confirmation:'EMPTY_TRASH'});
 assert.equal(emptied.removed,128);assert.equal(emptied.bytesFreed,1280);
 assert.equal((await Quota.findById(BOOKINGS)).bytes,80);
 assert.equal(await Message.countDocuments({mailbox:BOOKINGS,folder:'2'}),5);
 assert.equal(await Message.countDocuments({mailbox:'other@qa.invalid'}),5);
 assert.equal(await Message.countDocuments({mailbox:BOOKINGS,state:'pending'}),2);
 assert.ok(await Message.findById(rows[0]._id),'a restored email is preserved');
 assert.equal((await call('/trash','DELETE',{confirmation:'EMPTY_TRASH'})).removed,0);
 assert.equal((await Quota.findById(BOOKINGS)).bytes,80);
 const rollback=await Message.create({mailbox:BOOKINGS,folder:'3',state:'received',bytes:10});
 await Quota.updateOne({_id:BOOKINGS},{$inc:{bytes:10}});
 const failedQuota=t.mock.method(Quota,'updateOne',()=>{throw Error('Isolated quota failure');});
 await call('/trash','DELETE',{confirmation:'EMPTY_TRASH'},500);
 failedQuota.mock.restore();
 assert.ok(await Message.findById(rollback._id),'quota failure rolls back message deletion');
 assert.equal((await Quota.findById(BOOKINGS)).bytes,90);
});
