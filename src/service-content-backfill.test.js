const test=require('node:test');const assert=require('node:assert/strict');
const {backfillBookingServiceContent}=require('./service-content-backfill');
const defaults=require('../contracts/setup-catalog.json');
test('Booking service content fills empty legacy fields while preserving edits, deletion and later intentional clears',async()=>{
 const rows=new Map([
  ['service:dj',{value:{id:'dj',name:'Custom DJ name',description:'',imageUrl:'',icon:'',descriptionAr:'وصف خاص'}}],
  ['service:mc',{value:{id:'mc',description:'Custom MC copy',imageUrl:'https://example.test/mc.webp'}}],
 ]);
 const Entry={exists:async({key})=>rows.has(key),updateOne:async(query,patch,options)=>{
  let row=rows.get(query.key);
  if(!row){if(options?.upsert)rows.set(query.key,structuredClone(patch.$setOnInsert));return;}
  if(query['value.deleted']&&row.value.deleted)return;
  if(query.$or){const key=Object.keys(patch.$set)[0].slice(6);if(row.value[key]!==undefined&&row.value[key]!==null&&row.value[key]!=='')return;}
  for(const [path,value]of Object.entries(patch.$set||{}))row.value[path.slice(6)]=value;
 }};
 await backfillBookingServiceContent(Entry);
 const dj=rows.get('service:dj').value,mc=rows.get('service:mc').value;
 assert.equal(dj.description,defaults.find(row=>row.id==='dj').description);assert.equal(dj.imageUrl,'/echo/dj-service-hero.webp');assert.equal(dj.name,'Custom DJ name');assert.equal(dj.descriptionAr,'وصف خاص');assert.equal(mc.description,'Custom MC copy');assert.equal(mc.imageUrl,'https://example.test/mc.webp');
 dj.description='';await backfillBookingServiceContent(Entry);assert.equal(dj.description,'','Do not refill intentional blanks after migration');
 rows.delete('_meta:booking-service-content-v1');rows.get('service:mc').value={id:'mc',deleted:true};await backfillBookingServiceContent(Entry);assert.deepEqual(rows.get('service:mc').value,{id:'mc',deleted:true});
 rows.delete('_meta:booking-service-content-v1');rows.delete('service:mc');await backfillBookingServiceContent(Entry);assert.equal(rows.has('service:mc'),false,'An absent MC service is not recreated by content migration');
});
