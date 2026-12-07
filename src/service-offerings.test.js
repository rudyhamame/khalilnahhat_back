const test=require('node:test');
const assert=require('node:assert/strict');
const mongoose=require('mongoose');
const {registerSetupCatalog,isOffering,list}=require('./setup-catalog');
const {ServicePrice}=require('./models');
const deletion=require('./permanent-deletion');
const {stepsOf}=require('./tree-core');

test('service CRUD uses the shared catalogue, separates categories, and retains deletion markers',async()=>{
 const Entry=mongoose.model('SetupCatalogEntry'),rows=[{key:'service:dj',value:{id:'dj',kind:'service',name:'DJ',isActive:true,sortOrder:0}},{key:'service:mc',value:{id:'mc',kind:'service',name:'MC',isActive:true,sortOrder:1}},{key:'service:sound',value:{id:'sound',kind:'service',name:'Sound',isActive:true,sortOrder:2}}];
 const originals=[];const stub=(object,key,fn)=>{originals.push(()=>{object[key]=fn.old;});fn.old=object[key];object[key]=fn;};
 stub(Entry,'exists',async()=>true);
 stub(Entry,'find',query=>{const result={lean:async()=>rows.filter(row=>query.key instanceof RegExp?query.key.test(row.key):query.key?.$not?!query.key.$not.test(row.key):true),sort:()=>result};return result;});
 stub(Entry,'findOneAndUpdate',(query,patch)=>({lean:async()=>{const row=rows.find(row=>row.key===query.key);row.value.last+=patch.$inc['value.last'];return row;}}));
 stub(Entry,'findOne',query=>({lean:async()=>rows.find(row=>row.key===query.key)}));
 stub(Entry,'create',async row=>{rows.push(structuredClone(row));});
 stub(Entry,'updateOne',async(query,patch)=>{let row=rows.find(row=>row.key===query.key);if(!row){row={key:query.key};rows.push(row);Object.assign(row,structuredClone(patch.$setOnInsert||{}));}Object.assign(row,structuredClone(patch.$set||{}));if(patch.$max){row.value||={};row.value.last=Math.max(row.value.last||0,patch.$max['value.last']);}});
 stub(ServicePrice,'updateOne',async()=>{});stub(deletion,'prepare',async()=>({}));stub(deletion,'finish',async()=>{});
 try{
  const routes=new Map(),admin=()=>{};const app=Object.fromEntries(['get','post','put','delete'].map(method=>[method,(url,...handlers)=>routes.set(method+' '+url,handlers)]));registerSetupCatalog(app,{requireAdmin:admin});
  const call=async(method,url,body={},params={})=>{let code=200,result;const res={set(){return res;},status(n){code=n;return res;},json(value){result=value;return res;}};const route=routes.get(method+' '+url);assert.equal(route[0],admin,'Admin authorization is required');await route.at(-1)({body,params},res);return{code,body:result};};
  assert.deepEqual((await call('get','/api/admin/services')).body.items.map(row=>row.id),['dj','mc','rental']);
  const created=await call('post','/api/admin/services',{name:'Photo booth',description:'Memories for every guest',isActive:true,sortOrder:10});
  assert.equal(created.code,201);assert.equal(created.body.item.bookingSection,4);assert.equal(created.body.item.id,'photo-booth');assert.equal(created.body.item.serviceType,'offering');assert.equal(created.body.item.selectionField,'');assert.ok(isOffering(created.body.item));
  assert.equal(stepsOf([created.body.item]).custom,true);assert.equal(stepsOf([created.body.item]).rental,false);
  const duplicate=await call('post','/api/admin/services',{name:'Photo booth'});assert.equal(duplicate.body.item.id,'photo-booth-2');
  const edited=await call('put','/api/admin/services/:id',{name:'Portrait booth',isActive:false},{id:'photo-booth'});assert.equal(edited.code,200);assert.equal(edited.body.item.bookingSection,4);assert.equal(edited.body.item.id,'photo-booth');assert.equal(edited.body.item.isActive,false);assert.equal(stepsOf([edited.body.item]).custom,undefined);
  assert.equal((await call('put','/api/admin/services/:id',{name:'Wrong'},{id:'sound'})).code,404,'Equipment categories cannot be edited as offerings');
  assert.equal((await call('delete','/api/admin/rental-categories/:id',{}, {id:'photo-booth'})).code,400,'Service offerings cannot be deleted as categories');
  assert.equal((await call('post','/api/admin/services',{name:'',unexpected:true})).code,400);
  assert.equal((await call('delete','/api/admin/services/:id',{}, {id:'photo-booth'})).code,200);
  assert.equal(rows.find(row=>row.key==='service:photo-booth').value.deleted,true);
  assert.ok(!(await call('get','/api/admin/services')).body.items.some(row=>row.id==='photo-booth'));
  const again=await call('post','/api/admin/services',{name:'Photo booth'});assert.equal(again.body.item.id,'photo-booth-3','Deleted IDs are not reused by the Services editor');
  const rental=rows.find(row=>row.key==='service:rental').value;
  assert.equal(rental.selectionField,'rental.requested');assert.equal(stepsOf([rental]).rental,true);assert.equal(stepsOf([rental]).custom,undefined);
  const hiddenRental=await call('put','/api/admin/services/:id',{name:'Event equipment rental',isActive:false},{id:'rental'});
  assert.equal(hiddenRental.code,200);assert.equal(hiddenRental.body.item.selectionField,'rental.requested');
  assert.ok(!(await list()).some(row=>row.id==='sound'),'Hiding Rental equipment hides its public categories');
  assert.ok((await list(true)).some(row=>row.id==='sound'),'The underlying categories remain intact for admins');
  assert.equal(stepsOf(await list(true)).rental,false);
  const publishedRental=await call('put','/api/admin/services/:id',{name:'Event equipment rental',isActive:true},{id:'rental'});
  assert.equal(publishedRental.code,200);assert.ok((await list()).some(row=>row.id==='sound'));assert.equal(stepsOf(await list()).rental,true);
  assert.equal((await call('delete','/api/admin/services/:id',{}, {id:'rental'})).code,200);
  assert.ok(!(await list()).some(row=>row.id==='sound'));assert.equal(rows.find(row=>row.key==='service:rental').value.deleted,true);
  delete require.cache[require.resolve('./setup-catalog')];
  const restarted=require('./setup-catalog');await restarted.list(true);
  assert.equal(rows.find(row=>row.key==='service:rental').value.deleted,true,'Restarting must not restore a deleted rental service');

 }finally{for(const restore of originals.reverse())restore();}
});
