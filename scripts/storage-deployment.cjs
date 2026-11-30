// Run inside the API container. Prints only a temporary reservation ID.
const {createHmac}=require('node:crypto');
(async()=>{
 if(!(Number(process.env.ECHO_STORAGE_LIMIT_BYTES)>0)){console.log('disabled');return;}
 const [action,value]=process.argv.slice(2),body=action==='release'?{action,token:value}:{action:'reserve',bytes:Number(value)};
 const time=String(Date.now()),signature=createHmac('sha256',process.env.MEDIA_SIGNING_KEY).update(`${time}:${JSON.stringify(body)}`).digest('hex');
 const response=await fetch(`http://127.0.0.1:${process.env.PORT||4310}/api/internal/storage-deployment`,{method:'POST',headers:{'content-type':'application/json','x-echo-storage-time':time,'x-echo-storage-signature':signature},body:JSON.stringify(body),signal:AbortSignal.timeout(60000)});
 const result=await response.json();if(!response.ok)throw Error(result.message||'Storage admission failed');
 if(action!=='release')console.log(result.token);
})().catch(error=>{console.error(error.message);process.exitCode=1;});
