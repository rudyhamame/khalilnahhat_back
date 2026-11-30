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
   if(!level||state[level]||(state['attempt_'+level]!==undefined&&clock()-state['attempt_'+level]<300000))return;
   state['attempt_'+level]=clock();await save();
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
 return {reserve,check,start,flush:()=>notices};
}
let instance,snapshot=null,reading=null;
function invalidate(){snapshot=null;}
async function measured(){if(snapshot&&Date.now()-snapshot.at<2000)return snapshot.usage;reading||=require('./disk-usage').measure().then(usage=>{snapshot={at:Date.now(),usage};return usage;}).finally(()=>{reading=null;});return reading;}
function quota(){return instance||=createQuota({measure:measured,limitBytes:Number(process.env.ECHO_STORAGE_LIMIT_BYTES),stateFile:process.env.ECHO_STORAGE_ALERT_STATE||'/app/.runtime/storage-quota-alerts.json'});}
async function reserve(bytes){if(!configured())return ()=>{};const release=await quota().reserve(bytes);return ()=>{release();invalidate();};}
function growth(req){
 if(!['POST','PUT','PATCH'].includes(req.method))return false;
 const route=req.originalUrl.split('?')[0];
 if(route==='/api/internal/storage-deployment')return false;
 if(/^\/api\/auth\/(?!signup)/.test(route)||/^\/api\/(?:health|ready|session-token)(?:\/|$)/.test(route))return false;
 if(/\/(?:client-delete|delete|trash|empty-trash|purge)(?:\/|$)/.test(route))return false;
 // The upload store reserves the exact payload size after deduplication.
 if(String(req.headers['content-type']||'').startsWith('multipart/form-data'))return false;
 return route.startsWith('/api/');
}
async function middleware(req,res,next){
 if(!configured()||!growth(req))return next();
 try{
  const length=Number(req.headers['content-length']);
  const release=await reserve(Number.isFinite(length)&&length>0?Math.max(16*1024,length):8*1024**2);
  res.once('finish',release);res.once('close',release);return next();
 }catch(error){return res.status(error.status||503).json({message:error.message,code:error.code});}
}
module.exports={configured,totalOf,complete,view,createQuota,reserve,middleware,growth,start:()=>configured()?quota().start():()=>{}};

// Local deployment tools reserve growth in the same process as user uploads.
// HMAC and a short timestamp window prevent public callers from reserving space.
const leases=new Map();
async function deployment(req,res){
 const crypto=require('node:crypto'),body=req.body||{},time=String(req.get('x-echo-storage-time')||''),signature=String(req.get('x-echo-storage-signature')||''),secret=process.env.MEDIA_SIGNING_KEY;
 const expected=secret?crypto.createHmac('sha256',secret).update(`${time}:${JSON.stringify(body)}`).digest('hex'):'';
 if(!secret||!/^\d+$/.test(time)||Math.abs(Date.now()-Number(time))>60000||signature.length!==64||!crypto.timingSafeEqual(Buffer.from(signature),Buffer.from(expected)))return res.status(404).json({message:'Not found.'});
 if(body.action==='release'){
  const lease=leases.get(body.token);if(lease){clearTimeout(lease.timer);lease.release();leases.delete(body.token);}return res.json({released:true});
 }
 if(body.action!=='reserve'||!Number.isSafeInteger(body.bytes)||body.bytes<0)return res.status(400).json({message:'Invalid storage reservation.'});
 try{
  const release=await reserve(body.bytes),token=crypto.randomUUID();
  const timer=setTimeout(()=>{release();leases.delete(token);},600000);timer.unref();leases.set(token,{release,timer});
  return res.json({token});
 }catch(error){return res.status(error.status||503).json({message:error.message,code:error.code});}
}
module.exports.deployment=deployment;
