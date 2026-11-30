const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {directories,sizeOf}=require('./disk-usage');

test('sizeOf adds the files of a folder and its sub folders',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'usage-'));
 fs.writeFileSync(path.join(root,'a.bin'),Buffer.alloc(1000));
 fs.mkdirSync(path.join(root,'sub'));fs.writeFileSync(path.join(root,'sub','b.bin'),Buffer.alloc(500));
 const result=await sizeOf(root,Date.now()+5000);
 assert.equal(result.bytes,1500);assert.equal(result.files,2);assert.equal(result.partial,false);
 fs.rmSync(root,{recursive:true});
});

test('a listed folder inside another listed folder is counted once',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'usage-'));fs.mkdirSync(path.join(root,'inner'));
 assert.deepEqual(directories({DISK_USAGE_DIRS:`${root},${path.join(root,'inner')}`}),[root]);
 fs.rmSync(root,{recursive:true});
});

test('concurrent stats count every file, including media and nested dependencies',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'usage-many-'));
 try{
  for(const name of ['media','node_modules/package/node_modules/dependency'])fs.mkdirSync(path.join(root,name),{recursive:true});
  let expected=0;
  for(let i=1;i<=100;i++){fs.writeFileSync(path.join(root,'media',`${i}.bin`),Buffer.alloc(i));expected+=i;}
  fs.writeFileSync(path.join(root,'node_modules/package/node_modules/dependency','data.bin'),Buffer.alloc(123));expected+=123;
  fs.symlinkSync(path.join(root,'media'),path.join(root,'alias'));
  const result=await sizeOf(root,Date.now()+5000);
  assert.equal(result.bytes,expected);assert.equal(result.files,101);assert.equal(result.partial,false);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('unreadable or missing directories are marked as a partial count',async()=>{
 const result=await sizeOf(path.join(os.tmpdir(),'missing-usage-'+Date.now()),Date.now()+5000);
 assert.equal(result.partial,true);
});

test('database totals use storage metadata and keep external storage distinct',async()=>{
 const mongoose=require('mongoose'),{databaseUsage}=require('./disk-usage');
 const previous=mongoose.connection.db,uri=process.env.MONGODB_URI;
 let command;
 try{
  process.env.MONGODB_URI='mongodb+srv://example.invalid/khalil';
  mongoose.connection.db={command:async value=>{command=value;return {storageSize:100,indexSize:30,dataSize:80,objects:12,collections:3};}};
  const result=await databaseUsage();
  assert.equal(result.bytes,130);assert.equal(result.documents,12);assert.equal(result.external,true);assert.equal(command.dbStats,1);
  mongoose.connection.db={command:async()=>{throw Error('unavailable');}};
  const missing=await databaseUsage();assert.equal(missing.available,false);assert.equal(missing.bytes,null);
 }finally{mongoose.connection.db=previous;if(uri===undefined)delete process.env.MONGODB_URI;else process.env.MONGODB_URI=uri;}
});
