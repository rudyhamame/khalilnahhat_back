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
