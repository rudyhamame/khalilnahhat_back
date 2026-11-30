const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {createQuota,growth}=require('./storage-quota');
const usage=bytes=>({app:{bytes,partial:false,directories:[{path:'/usage/frontend'}]},database:{available:true,bytes:0}});
async function fixture(t,options={}){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'echo-quota-'));t.after(()=>fs.rm(dir,{force:true,recursive:true}));return {limitBytes:1000,headroomBytes:0,stateFile:path.join(dir,'alerts.json'),send:async()=>{},...options};}
test('concurrent writes reserve total app space; release is idempotent',async t=>{
 const quota=createQuota(await fixture(t,{measure:async()=>usage(850)}));
 const first=await quota.reserve(100);
 await assert.rejects(quota.reserve(100),error=>error.status===507&&error.code==='ECHO_STORAGE_LIMIT');
 first();first();const next=await quota.reserve(100);next();
});
test('the total includes external database storage, and missing measurements refuse growth',async t=>{
 let current=usage(800);current.database.bytes=150;
 const quota=createQuota(await fixture(t,{measure:async()=>current}));
 await assert.rejects(quota.reserve(51),error=>error.status===507);
 current={...usage(100),database:{available:false}};
 await assert.rejects(quota.reserve(1),error=>error.status===503);
 current={...usage(100),app:{bytes:100,partial:true,directories:[{path:'/usage/frontend'}]}};
 await assert.rejects(quota.reserve(1),error=>error.status===503);
});
test('90% and full alerts are durable, separate, rearmed after cleanup, and never sent repeatedly',async t=>{
 let bytes=910;const sent=[],options=await fixture(t,{measure:async()=>usage(bytes),send:async level=>sent.push(level)});
 let quota=createQuota(options);await quota.check();await quota.check();assert.deepEqual(sent,['warning']);
 quota=createQuota(options);await quota.check();assert.deepEqual(sent,['warning']);
 bytes=1000;await quota.check();await quota.check();assert.deepEqual(sent,['warning','limit']);
 bytes=800;await quota.check();bytes=910;await quota.check();assert.deepEqual(sent,['warning','limit','warning']);
});
test('failed alerts retry later and are not marked delivered',async t=>{
 let now=1000000,attempts=0;const options=await fixture(t,{measure:async()=>usage(950),clock:()=>now,send:async()=>{attempts++;if(attempts===1)throw Error('mail offline');}});
 const quota=createQuota(options);await assert.rejects(quota.check());await quota.check();assert.equal(attempts,1);
 now+=300001;await quota.check();await quota.check();assert.equal(attempts,2);
});
test('reads, cleanup and existing-account access remain available; content additions require admission',()=>{
 const req=(method,url,type)=>({method,originalUrl:url,headers:{'content-type':type||'application/json'}});
 for(const r of [req('GET','/api/service-requests/mine'),req('DELETE','/api/trash'),req('POST','/api/service-requests/a/client-delete'),req('POST','/api/auth/login')])assert.equal(growth(r),false);
 for(const r of [req('POST','/api/auth/signup'),req('POST','/api/service-requests'),req('PUT','/api/admin/content')])assert.equal(growth(r),true);
 assert.equal(growth(req('POST','/api/upload','multipart/form-data; boundary=example')),false);
});

test('deployment reservations require a fresh valid signature and can be released',async()=>{
 const {deployment}=require('./storage-quota'),{createHmac}=require('node:crypto');
 const savedKey=process.env.MEDIA_SIGNING_KEY,savedLimit=process.env.ECHO_STORAGE_LIMIT_BYTES;
 process.env.MEDIA_SIGNING_KEY='isolated-test-key';delete process.env.ECHO_STORAGE_LIMIT_BYTES;
 const call=async(body,{time=String(Date.now()),signature}={})=>{
  signature??=createHmac('sha256','isolated-test-key').update(`${time}:${JSON.stringify(body)}`).digest('hex');
  const res={code:200,status(code){this.code=code;return this;},json(value){this.body=value;return this;}};
  await deployment({body,get:key=>key==='x-echo-storage-time'?time:signature},res);return res;
 };
 try{
  assert.equal((await call({action:'reserve',bytes:100},{signature:'a'.repeat(64)})).code,404);
  assert.equal((await call({action:'reserve',bytes:100},{time:String(Date.now()-120000)})).code,404);
  assert.equal((await call({action:'reserve',bytes:-1})).code,400);
  const approved=await call({action:'reserve',bytes:100});assert.equal(approved.code,200);assert.ok(approved.body.token);
  assert.equal((await call({action:'release',token:approved.body.token})).body.released,true);
 }finally{
  if(savedKey===undefined)delete process.env.MEDIA_SIGNING_KEY;else process.env.MEDIA_SIGNING_KEY=savedKey;
  if(savedLimit===undefined)delete process.env.ECHO_STORAGE_LIMIT_BYTES;else process.env.ECHO_STORAGE_LIMIT_BYTES=savedLimit;
 }
});
