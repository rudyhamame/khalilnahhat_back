// Called only after the candidate API is healthy. Deployment timestamps survive restarts and container replacements.
const mongoose=require('mongoose');
const {recordDeployment}=require('../src/deployment-info');
(async()=>{
 try{
  await mongoose.connect(process.env.MONGODB_URI,{dbName:process.env.MONGODB_DB_NAME||'khalil',serverSelectionTimeoutMS:15000});
  const entry=await recordDeployment(process.argv[2]);
  console.log('Backend deployment recorded:',entry.deployedAt.toISOString());
 }finally{await mongoose.disconnect();}
})().catch(error=>{console.error('Could not record backend deployment:',error.name);process.exitCode=1;});
