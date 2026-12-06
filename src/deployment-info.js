const mongoose=require('mongoose');
const DeploymentInfo=mongoose.models.DeploymentInfo||mongoose.model('DeploymentInfo',new mongoose.Schema({_id:String,revision:{type:String,required:true},deployedAt:{type:Date,required:true}},{versionKey:false}));
async function recordDeployment(revision,{clock=()=>new Date(),write=entry=>DeploymentInfo.findOneAndUpdate({_id:'backend'},{$set:entry},{upsert:true})}={}){
 if(typeof revision!=='string'||!/^[a-f0-9]{7,64}$/.test(revision))throw new Error('A Git revision is required.');
 const deployedAt=clock();if(!(deployedAt instanceof Date)||!Number.isFinite(deployedAt.getTime()))throw new Error('Invalid deployment time.');
 const entry={revision,deployedAt};await write(entry);return entry;
}
function registerDeploymentInfo(app,{requireAdmin,read=()=>DeploymentInfo.findById('backend').lean()}){
 app.get('/api/admin/deployment-info',requireAdmin,async(_req,res)=>{
  res.set('Cache-Control','no-store');
  try{const entry=await read();res.json({backend:entry?{revision:entry.revision,deployedAt:new Date(entry.deployedAt).toISOString()}:null});}
  catch{res.status(503).json({message:'Deployment information is temporarily unavailable.'});}
 });
}
module.exports={recordDeployment,registerDeploymentInfo};
