const {test}=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const {registerEventFiles,matchesType}=require('./event-files');
async function fixture(t){
  const app=express(),uploads=[];
  registerEventFiles(app,{requireAuth:(req,res,next)=>{if(req.headers.authorization!=='Bearer client')return res.sendStatus(401);req.authUser={id:'client-1'};next();},optionalAuth:(req,res,next)=>{req.authUser=req.headers.authorization==='Bearer client'?{id:'client-1'}:null;next();},uploadImpl:async(buffer,options)=>{uploads.push(options);return {secure_url:'https://res.cloudinary.com/demo/'+options.public_id};}});
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const send=(bytes,type,kind,auth=true)=>{const form=new FormData();form.append('kind',kind);form.append('file',new Blob([Buffer.from(bytes)],{type}),'upload');return fetch(`http://127.0.0.1:${server.address().port}/api/ai-booking/event-files`,{method:'POST',headers:auth?{Authorization:'Bearer client'}:{},body:form});};
  return {send,uploads};
}
const JPEG=[0xff,0xd8,0xff,0xe0,0,0,0,0],PDF=[0x25,0x50,0x44,0x46,0x2d,0x31];
test('authenticated clients upload private photos and documents; the file must really be what it claims',async t=>{
  const {send,uploads}=await fixture(t);
  const photo=await send(JPEG,'image/jpeg','photo');assert.equal(photo.status,200);
  assert.match((await photo.json()).sha256,/^[a-f0-9]{64}$/);
  const document=await send(PDF,'application/pdf','file');assert.equal(document.status,200);
  assert.match((await document.json()).sha256,/^[a-f0-9]{64}$/);
  assert.equal((await send(Buffer.from('#!/bin/sh\nrm -rf /'),'image/jpeg','photo')).status,400); // a script renamed as a photo
  assert.equal((await send(JPEG,'image/jpeg','file')).status,400); // a photo is not a document
  assert.equal(uploads.length,2);
  assert.equal(matchesType(Buffer.from('RIFF\0\0\0\0WEBPVP8 '),'image/webp'),true);
});
test('guest uploads require an account; client files use authenticated delivery',async t=>{const {send,uploads}=await fixture(t);assert.equal((await send(JPEG,'image/jpeg','photo',false)).status,401);assert.equal((await send(JPEG,'image/jpeg','photo',true)).status,200);assert.equal(uploads[0].type,'authenticated');assert.equal(uploads[0].ownerId,'client-1');});
test('size limits: photos up to 10 MB, documents up to 10 MB, nothing above 10 MB',async t=>{
  const {send,uploads}=await fixture(t);
  const sized=(head,size)=>{const bytes=Buffer.alloc(size);Buffer.from(head).copy(bytes);return bytes;};
  assert.equal((await send(sized(JPEG,10*1024*1024),'image/jpeg','photo')).status,200);
  const bigPhoto=await send(sized(JPEG,10*1024*1024+1),'image/jpeg','photo');
  assert.equal(bigPhoto.status,413);assert.match((await bigPhoto.json()).message,/Files can be up to 10 MB/);
  assert.equal((await send(sized(PDF,10*1024*1024),'application/pdf','file')).status,200);
  assert.equal((await send(sized(PDF,10*1024*1024+1),'application/pdf','file')).status,413);
  assert.equal(uploads.length,2);
});
