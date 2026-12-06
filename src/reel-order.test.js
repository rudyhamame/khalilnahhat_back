const test=require('node:test'),assert=require('node:assert/strict');
const {reorderReels}=require('./reel-order');
const a='a'.repeat(24),b='b'.repeat(24),c='c'.repeat(24);
const rows=[{_id:a,kind:'video',reel:true},{_id:b,kind:'video',reel:true},{_id:c,kind:'photo',reel:false}];
test('Done saves every Reel position in one batch without touching publication or gallery order',async()=>{
 let writes=0;const result=await reorderReels({ids:[a,b],previousIds:[b,a]},{read:async()=>rows,write:async operations=>{writes++;assert.deepEqual(operations.map(row=>row.updateOne.filter._id),[a,b]);assert.deepEqual(operations.map(row=>row.updateOne.update),[{$set:{reelOrder:0}},{$set:{reelOrder:1}}]);assert.ok(operations.every(row=>row.updateOne.timestamps===false));}});
 assert.equal(writes,1);assert.deepEqual(result.ids,[a,b]);
});
test('changed catalogues, duplicates, unrelated media and partial lists cannot overwrite Reel order',async()=>{
 for(const body of [{ids:[a,a],previousIds:[b,a]},{ids:[a,c],previousIds:[b,a]},{ids:[a],previousIds:[b,a]},{ids:[a,b],previousIds:[a,b]}]){
  await assert.rejects(()=>reorderReels(body,{read:async()=>rows,write:()=>assert.fail('Invalid order must not be written')}));
 }
});
test('persisted order precedes newly added Reels and Instagram drafts remain reorderable',async()=>{
 const records=[{_id:a,kind:'video',reel:true,reelOrder:1},{_id:b,kind:'video',reel:true,reelOrder:0},{_id:c,kind:'video',reel:false,mediaUrl:'https://www.instagram.com/reel/ABC/'}];
 assert.deepEqual((await reorderReels({ids:[c,b,a],previousIds:[b,a,c]},{read:async()=>records,write:async()=>{}})).ids,[c,b,a]);
});
