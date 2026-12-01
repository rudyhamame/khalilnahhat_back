// Protect existing customer references without changing their persisted URLs.
const mongoose=require('mongoose');
(async()=>{
 await mongoose.connect(process.env.MONGODB_URI||process.env.MONGO_URI,{dbName:process.env.MONGODB_DB_NAME||'khalil'});
 const {ServiceRequest}=require('../src/models'),{EventDraft}=require('../src/event-drafts');
 const media=require('../src/vps-media');if(!media.enabled())throw Error('This migration requires VPS media storage');
 let references=0,changed=0;
 for(const Model of [ServiceRequest,EventDraft])for await(const row of Model.find({}).select('order userId').lean().cursor()){
  const values=[];const refs=row.order?.references;for(const key of ['photos','files'])for(const item of refs?.[key]||[])if(item?.url)values.push(item.url);references+=values.length;changed+=await media.store().protect(values,String(row.userId||row._id));
 }
 console.log(JSON.stringify({references,protectedAssets:changed}));await mongoose.disconnect();
})().catch(error=>{console.error(error.message);process.exitCode=1;});
