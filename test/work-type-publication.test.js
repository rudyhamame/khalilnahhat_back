const test=require('node:test');const assert=require('node:assert/strict');
const {createService}=require('../src/music-ontology/service');
function fixture(){
 const rows=[{externalId:'MIX',name:'Mix',revision:1},{externalId:'LIVE',name:'Live',isPublished:false,revision:2}];
 const models={DjWorkTypeSeed:{findOneAndUpdate:()=>({lean:async()=>({externalId:'defaults-v1'})})},DjWorkType:{
  find:query=>({sort:()=>({lean:async()=>rows.filter(row=>!query.isPublished||row.isPublished!==false).map(row=>({...row}))})}),
  exists:async query=>rows.some(row=>row.externalId===query.externalId),
  findOneAndUpdate:(query,patch)=>({lean:async()=>{const row=rows.find(row=>row.externalId===query.externalId&&row.revision===query.revision);if(!row)return null;Object.assign(row,patch.$set);row.revision+=patch.$inc.revision;return {...row};}}),
 }};
 return {rows,service:createService({models})};
}
test('public work types exclude unpublished rows and legacy rows remain published',async()=>{
 const {service}=fixture();assert.deepEqual((await service.listWorkTypes(false)).map(row=>row.id),['MIX']);
 const admin=await service.listWorkTypes(true);assert.equal(admin.length,2);assert.equal(admin[0].isPublished,true);assert.equal(admin[1].isPublished,false);
});
test('publish toggle changes only status and revision and rejects stale writes',async()=>{
 const {service,rows}=fixture();const item=await service.publishWorkType('LIVE',{isPublished:true,revision:2});
 assert.equal(item.isPublished,true);assert.equal(item.revision,3);assert.equal(rows[1].name,'Live');assert.equal((await service.listWorkTypes(false)).length,2);
 await assert.rejects(()=>service.publishWorkType('LIVE',{isPublished:false,revision:2}),error=>error.status===409);
 await assert.rejects(()=>service.publishWorkType('MISSING',{isPublished:false,revision:1}),error=>error.status===404);
 await assert.rejects(()=>service.publishWorkType('LIVE',{isPublished:'false',revision:3}));
 await service.publishWorkType('LIVE',{isPublished:false,revision:3});assert.equal((await service.listWorkTypes(false)).length,1);
});
