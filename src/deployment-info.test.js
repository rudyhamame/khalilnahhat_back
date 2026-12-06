const test=require('node:test');
const assert=require('node:assert/strict');
const {recordDeployment,registerDeploymentInfo}=require('./deployment-info');
test('deployment metadata records the successful activation time and supplied revision',async()=>{
 const now=new Date('2026-12-06T17:32:45.000Z'),revision='1234567890abcdef1234567890abcdef12345678';let saved;
 const entry=await recordDeployment(revision,{clock:()=>now,write:async value=>{saved=value;}});
 assert.deepEqual(entry,{revision,deployedAt:now});assert.deepEqual(saved,entry);
 await assert.rejects(()=>recordDeployment('not a revision',{write:()=>assert.fail('Invalid revision must not be saved')}));
});
test('admin deployment endpoint is protected, uncached, and does not invent missing timestamps',async()=>{
 let handler,read=async()=>null;const admin=()=>{},app={get(path,...middleware){assert.equal(path,'/api/admin/deployment-info');assert.equal(middleware[0],admin);handler=middleware.at(-1);}};
 registerDeploymentInfo(app,{requireAdmin:admin,read:()=>read()});
 const call=async()=>{let body,status=200;const headers={},res={set(key,value){headers[key]=value;return res;},status(value){status=value;return res;},json(value){body=value;return res;}};await handler({},res);return {body,status,headers};};
 assert.deepEqual((await call()).body,{backend:null});
 read=async()=>({revision:'1234567',deployedAt:new Date('2026-12-06T17:32:45Z'),internal:'not public'});
 const result=await call();assert.equal(result.headers['Cache-Control'],'no-store');assert.deepEqual(result.body,{backend:{revision:'1234567',deployedAt:'2026-12-06T17:32:45.000Z'}});
 read=async()=>{throw Error('Database failure');};assert.equal((await call()).status,503);
});
