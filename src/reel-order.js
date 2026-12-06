const {z}=require('zod');
const {instagramReelUrl}=require('./instagram-reel');
const id=z.string().regex(/^[a-f\d]{24}$/i);
const ids=z.array(id).min(1).max(1000).refine(value=>new Set(value).size===value.length,'Reel IDs must be unique.');
const input=z.object({ids,previousIds:ids}).strict();
const isReel=row=>row.kind==='video'&&(row.reel||instagramReelUrl(row.mediaUrl));
const compare=(a,b)=>(Number.isInteger(a.reelOrder)?a.reelOrder:Number.MAX_SAFE_INTEGER)-(Number.isInteger(b.reelOrder)?b.reelOrder:Number.MAX_SAFE_INTEGER)||String(b._id).localeCompare(String(a._id));
async function reorderReels(body,{read,write}){
 const value=input.parse(body),rows=(await read()).filter(isReel).sort(compare),current=rows.map(row=>String(row._id));
 if(JSON.stringify(current)!==JSON.stringify(value.previousIds)||value.ids.length!==current.length||value.ids.some(id=>!current.includes(id)))throw Object.assign(Error('The Reel list changed. Reload it before changing the order.'),{status:409});
 await write(value.ids.map((id,index)=>({updateOne:{filter:{_id:id,kind:'video'},update:{$set:{reelOrder:index}},timestamps:false}})));
 return {ids:value.ids};
}
module.exports={reorderReels};
