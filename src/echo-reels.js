const {instagramReelUrl}=require('./instagram-reel');
const {z}=require('zod');
const ECHO_REEL_GOAL='echo-reel-9x16';
function isEchoReel(render){return Boolean(render&&render.goal===ECHO_REEL_GOAL&&render.status==='ready'&&render.publicId&&render.width>0&&render.height>0&&Math.abs(render.width/render.height-9/16)<.01);}
function publicReels(rows,videoUrl){
 return rows.filter(row=>!row.deletedAt&&row.test!==true).flatMap(row=>(row.renders||[]).filter(render=>render.echoPublished===true&&isEchoReel(render)).map(render=>({id:String(render._id),title:render.name||row.title||'Echo Reel',videoUrl:videoUrl(render),width:render.width,height:render.height,duration:render.duration||0,publishedAt:render.echoPublishedAt||render.createdAt}))).sort((a,b)=>new Date(b.publishedAt)-new Date(a.publishedAt)).slice(0,100);
}
function registerEchoReels(app,{requireAdmin,Recording,serialize,videoUrl}){
 app.post('/api/admin/reels/order',requireAdmin,async(req,res)=>{
  let session;
  try{
   session=await require('mongoose').startSession();
   let result;await session.withTransaction(async()=>{const {MediaItem}=require('./content');result=await require('./reel-order').reorderReels(req.body,{read:()=>MediaItem.find({kind:'video'}).session(session).lean(),write:operations=>MediaItem.bulkWrite(operations,{session})});});
   res.json(result);
  }catch(error){res.status(error instanceof z.ZodError?400:error.status||503).json({message:error instanceof z.ZodError?error.issues[0].message:error.status?error.message:'Reel order could not be saved. Please retry.'});}
  finally{await session?.endSession();}
 });
 app.post('/api/admin/reels',requireAdmin,async(req,res)=>{
  const parsed=z.object({title:z.string().trim().min(1).max(160),instagramUrl:z.string().trim().max(500).refine(value=>Boolean(instagramReelUrl(value)),'Enter a public Instagram Reel link (https://www.instagram.com/reel/…).'),isPublished:z.boolean().default(true)}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({message:parsed.error.issues[0]?.message||'Enter a title and Instagram Reel link.'});
  const {title,instagramUrl,isPublished}=parsed.data;
  const item=await require('./content').MediaItem.create({kind:'video',title,mediaUrl:instagramReelUrl(instagramUrl),reel:true,isPublished,category:'instagram-reel'});
  res.status(201).json({item:{id:String(item._id),title:item.title,mediaUrl:item.mediaUrl,reel:true,isPublished:item.isPublished,kind:'video'}});
 });
 app.get('/api/reels',async(_req,res)=>{
  res.set('Cache-Control','no-store');
  try{const rows=await Recording.find({deletedAt:null,test:{$ne:true},renders:{$elemMatch:{goal:ECHO_REEL_GOAL,status:'ready',echoPublished:true}}}).select('title renders deletedAt').sort({updatedAt:-1}).limit(100).lean();const own=publicReels(rows,videoUrl);
   // Instagram links use the official embed; existing uploaded videos keep their playback data.
   const media=await require('./content').MediaItem.find({kind:'video',reel:true,isPublished:true}).select('title mediaUrl durationSec updatedAt reelCrop reelOrder').sort({reelOrder:1,_id:-1}).limit(0).lean();
   const instagram=media.filter(m=>instagramReelUrl(m.mediaUrl)).map(m=>({id:'media-'+String(m._id),title:m.title||'Instagram Reel',source:'instagram',instagramUrl:instagramReelUrl(m.mediaUrl),publishedAt:m.updatedAt,reelOrder:m.reelOrder}));
   const gallery=media.filter(m=>/^https:\/\/.+\.(mp4|webm|mov|m4v)(\?.*)?$/i.test(m.mediaUrl)||/res\.cloudinary\.com\/.+\/video\/upload\//.test(m.mediaUrl)).map(m=>({id:'media-'+String(m._id),title:m.title||'Echo Reel',videoUrl:m.mediaUrl,width:0,height:0,duration:m.durationSec||0,crop:m.reelCrop||null,publishedAt:m.updatedAt,reelOrder:m.reelOrder}));
   res.json({items:[...instagram,...own,...gallery].sort((a,b)=>(Number.isInteger(a.reelOrder)?a.reelOrder:Number.MAX_SAFE_INTEGER)-(Number.isInteger(b.reelOrder)?b.reelOrder:Number.MAX_SAFE_INTEGER)||new Date(b.publishedAt)-new Date(a.publishedAt)).slice(0,100)});}
  catch{res.status(503).json({message:'Reels are temporarily unavailable. Please retry.'});}
 });
 app.post('/api/admin/live-recordings/:id/renders/:renderId/echo',requireAdmin,async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(![req.params.id,req.params.renderId].every(id=>/^[a-f\d]{24}$/i.test(id))||typeof req.body?.published!=='boolean')return res.status(400).json({message:'Choose a valid render and publication state.'});
  try{
   const row=await Recording.findOne({_id:req.params.id,deletedAt:null}),render=row?.renders.id(req.params.renderId);
   if(!isEchoReel(render))return res.status(409).json({message:'Finish an Echo 9:16 render before publishing to Reels.'});
   const updated=await Recording.findOneAndUpdate({_id:req.params.id,deletedAt:null,renders:{$elemMatch:{_id:req.params.renderId,goal:ECHO_REEL_GOAL,status:'ready',publicId:render.publicId}}},{$set:{'renders.$.echoPublished':req.body.published,'renders.$.echoPublishedAt':req.body.published?new Date():null}},{new:true});
   if(!updated)return res.status(409).json({message:'This render changed. Refresh and try again.'});
   res.json({item:serialize(updated)});
  }catch{res.status(503).json({message:'Publication could not be saved. Refresh and retry.'});}
 });
}
module.exports={ECHO_REEL_GOAL,isEchoReel,publicReels,registerEchoReels};
