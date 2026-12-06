const defaults=require('../contracts/setup-catalog.json');
// Move existing Booking-page content into the catalogue once. Never overwrite an administrator's values or revive a deleted service.
async function backfillBookingServiceContent(Entry,content=defaults){
 const marker='_meta:booking-service-content-v1';
 if(await Entry.exists({key:marker}))return;
 for(const service of content.filter(row=>row.kind==='service'&&['dj','mc'].includes(row.id))){
  for(const field of ['nameAr','description','descriptionAr','imageUrl','icon']){
   if(!service[field])continue;
   const path='value.'+field;
   await Entry.updateOne({key:'service:'+service.id,'value.deleted':{$ne:true},$or:[{[path]:{$exists:false}},{[path]:null},{[path]:''}]},{$set:{[path]:service[field]}});
  }
 }
 await Entry.updateOne({key:marker},{$setOnInsert:{key:marker,value:{migrated:true}}},{upsert:true});
}
module.exports={backfillBookingServiceContent};
