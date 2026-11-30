'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const HEADROOM=2*1024**2;
const configured=()=>Number(process.env.ECHO_STORAGE_LIMIT_BYTES)>0;
const totalOf=usage=>Number(usage.app.bytes)+(usage.database?.available?Number(usage.database.bytes):0);
const complete=usage=>!usage.app.partial&&usage.database?.available&&usage.app.directories.some(part=>part.path==='/usage/frontend');
const view=usage=>{const limitBytes=Number(process.env.ECHO_STORAGE_LIMIT_BYTES)||null,usedBytes=totalOf(usage);return {limitBytes,usedBytes,remainingBytes:limitBytes?Math.max(0,limitBytes-usedBytes):null,percent:limitBytes?Math.round(usedBytes/limitBytes*1000)/10:null,warningPercent:90};};
const gb=bytes=>(bytes/1024**3).toFixed(2)+' GB';
async function sendAlert(level,usage,limit){
 const title=level==='limit'?'Echo storage limit reached':'Echo storage is nearly full';
 const body=`Echo uses ${gb(totalOf(usage))} of its ${gb(limit)} storage limit. ${level==='limit'?'New uploads and content additions are blocked.':'Storage has reached 90%. Remove unused files or increase the limit.'} Existing files remain available.`;
 const {notificationAddress}=require('./business-mail-identity');
 const result=await require('./brevo').sendBrevoEmail({to:[{email:notificationAddress(),name:'Echo administrator'}],subject:title,textContent:body,htmlContent:`<p>${body}</p>`,tags:['echo-storage-'+level]});
 if(!result?.sent)throw Error('Storage notification was not delivered');
 require('./admin-alerts').alert('storage',body);
}
function createQuota({measure,limitBytes,stateFile,send=sendAlert,clock=Date.now,headroomBytes=HEADROOM}={}){
 let reserved=0,queue=Promise.resolve(),notices=Promise.resolve(),state=null,stopped=false;
 async function load(){if(!state){try{state=JSON.parse(await fs.readFile(stateFile,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;state={};}}return state;}
 async function save(){await fs.mkdir(path.dirname(stateFile),{recursive:true});const temporary=stateFile+'.tmp';await fs.writeFile(temporary,JSON.stringify(state),{mode:0o600});await fs.rename(temporary,stateFile);}
 function notify(usage,forced){
  const task=notices.then(async()=>{
   await load();const ratio=totalOf(usage)/limitBytes;
   if(ratio<.85&&!forced){if(state.warning||state.limit){state={};await save();}return;}
   const level=forced||(ratio>=1?'limit':ratio>=.9?'warning':null);
   if(!level||state[level]||clock()-(state.lastAttempt||0)<300000)return;
   state.lastAttempt=clock();await save();
   await send(level,usage,limitBytes);state[level]=true;await save();
  });notices=task.catch(()=>{});return task;
 }
 async function reserve(bytes=0){
  const task=queue.then(async()=>{
   const usage=await measure();
   if(!complete(usage))throw Object.assign(Error('Storage usage could not be verified. Please retry shortly.'),{status:503,code:'STORAGE_USAGE_UNAVAILABLE'});
   bytes=Math.max(0,Math.ceil(Number(bytes)||0));
   if(totalOf(usage)+reserved+bytes+headroomBytes>limitBytes){void notify(usage,'limit').catch(()=>{});throw Object.assign(Error('Echo has reached its 5 GB storage limit. Remove unused files or contact the administrator.'),{status:507,code:'ECHO_STORAGE_LIMIT'});}
   reserved+=bytes;let released=false;
   void notify(usage).catch(()=>{});
   return ()=>{if(!released){released=true;reserved-=bytes;}};
  });queue=task.catch(()=>{});return task;
 }
 async function check(){const usage=await measure();if(complete(usage))await notify(usage);return usage;}
 function start(){const run=()=>{if(!stopped)void check().catch(()=>{});};run();const timer=setInterval(run,300000);timer.unref?.();return ()=>{stopped=true;clearInterval(timer);};}
 return {reserve,check,start};
}
let instance;
function quota(){return instance||=createQuota({measure:()=>require('./disk-usage').measure(),limitBytes:Number(process.env.ECHO_STORAGE_LIMIT_BYTES),stateFile:process.env.ECHO_STORAGE_ALERT_STATE||'/app/.runtime/storage-quota-alerts.json'});}
async function reserve(bytes){return configured()?quota().reserve(bytes):()=>{};}
function growth(req){
 if(!['POST','PUT','PATCH'].includes(req.method))return false;
 const route=req.originalUrl.split('?')[0];
 if(/^\/api\/auth\/(?!signup)/.test(route)||/^\/api\/(?:health|ready|session-token)(?:\/|$)/.test(route))return false;
 if(/\/(?:client-delete|delete|trash|empty-trash|purge)(?:\/|$)/.test(route))return false;
 // The upload store reserves the exact payload size after deduplication.
 if(String(req.headers['content-type']||'').startsWith('multipart/form-data'))return false;
 return route.startsWith('/api/');
}
async function middleware(req,res,next){
 if(!configured()||!growth(req))return next();
 try{
  const release=await reserve(Math.max(16*1024,Number(req.headers['content-length'])||0));
  res.once('finish',release);res.once('close',release);return next();
 }catch(error){return res.status(error.status||503).json({message:error.message,code:error.code});}
}
module.exports={configured,totalOf,complete,view,createQuota,reserve,middleware,growth,start:()=>configured()?quota().start():()=>{}};
