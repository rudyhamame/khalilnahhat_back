const {z}=require('zod');
const {ServiceRequest}=require('./models');

const pose=z.object({x:z.number().min(-100).max(100),z:z.number().min(-100).max(100),rotation:z.number().min(-10000).max(10000)}).strict();
const layoutSchema=z.object({
 revision:z.number().int().min(0),
 positions:z.custom(value=>value&&typeof value==='object'&&!Object.keys(value).some(key=>['__proto__','constructor','prototype'].includes(key))).pipe(z.record(z.string().min(1).max(150).refine(key=>!['__proto__','constructor','prototype'].includes(key)),pose).refine(value=>Object.keys(value).length<=1000)),
 plan:z.object({room:z.object({auto:z.boolean(),width:z.number().min(8).max(200),depth:z.number().min(8).max(200)}).strict(),columns:z.number().int().min(0).max(40).nullable(),tables:z.number().int().min(0).max(500).nullable()}).strict(),
 extras:z.object({cake:z.boolean(),sweetheart:z.boolean()}).strict(),
}).strict();
const furniturePositions=z.record(z.string().regex(/^room:(table|column):[1-9]\d{0,2}$/),pose).refine(value=>Object.keys(value).length<=540);
const clientRoomSchema=z.object({revision:z.number().int().min(0),columns:z.number().int().min(0).max(40).nullable(),tables:z.number().int().min(0).max(500).nullable(),furniturePositions:furniturePositions.optional()}).strict();

function registerBookingRoom(app,{requireAuth,requireAdmin,Model=ServiceRequest}){
 app.get('/api/service-requests/:id/room',requireAuth,async(req,res)=>{
  const booking=await Model.findOne({externalId:req.params.id});
  if(!booking||(!req.authUser.isAdmin&&String(booking.userId)!==String(req.authUser._id)))return res.status(404).json({message:'Booking room not found.'});
  res.set('Cache-Control','private, no-store');
  return res.json({layout:booking.roomLayout||null});
 });
 app.put('/api/service-requests/:id/room',requireAdmin,async(req,res)=>{
  const parsed=layoutSchema.safeParse(req.body);
  if(!parsed.success)return res.status(400).json({message:'Room layout failed validation.'});
  const booking=await Model.findOne({externalId:req.params.id});
  if(!booking)return res.status(404).json({message:'Booking room not found.'});
  const {revision,...data}=parsed.data;
  const layout={...data,revision:revision+1,updatedAt:new Date(),updatedBy:String(req.authUser._id)};
  const condition={externalId:req.params.id,...(revision===0?{$or:[{'roomLayout.revision':0},{roomLayout:null}]}:{'roomLayout.revision':revision})};
  const saved=await Model.findOneAndUpdate(condition,{$set:{roomLayout:layout}},{new:true,runValidators:true});
  if(!saved)return res.status(409).json({message:'This room was updated elsewhere. Reopen the room before saving again.'});
  return res.json({layout:saved.roomLayout});
 });
 app.patch('/api/service-requests/:id/room',requireAuth,async(req,res)=>{
  const parsed=clientRoomSchema.safeParse(req.body);
  if(!parsed.success)return res.status(400).json({message:'Room settings failed validation.'});
  const booking=await Model.findOne({externalId:req.params.id});
  if(!booking||(!req.authUser.isAdmin&&String(booking.userId)!==String(req.authUser._id)))return res.status(404).json({message:'Booking room not found.'});
  const {revision,columns,tables,furniturePositions}=parsed.data,previous=booking.roomLayout||{};
  // Client updates may replace table/column poses, while every equipment pose stays intact.
  const positions=furniturePositions?{...Object.fromEntries(Object.entries(previous.positions||{}).filter(([key])=>!/^room:(table|column):/.test(key))),...furniturePositions}:previous.positions||{};
  const layout={...previous,positions,extras:previous.extras||{cake:false,sweetheart:false},plan:{...previous.plan,room:previous.plan?.room||{auto:true,width:14,depth:12},columns,tables},revision:revision+1,updatedAt:new Date(),updatedBy:String(req.authUser._id)};
  const condition={externalId:req.params.id,...(revision===0?{$or:[{'roomLayout.revision':0},{roomLayout:null}]}:{'roomLayout.revision':revision})};
  const saved=await Model.findOneAndUpdate(condition,{$set:{roomLayout:layout}},{new:true,runValidators:true});
  if(!saved)return res.status(409).json({message:'This room was updated elsewhere. Reopen the room before saving again.'});
  return res.json({layout:saved.roomLayout});
 });
}
module.exports={registerBookingRoom,layoutSchema};
