const {test}=require('node:test'),assert=require('node:assert/strict');
const {instagramReelUrl}=require('./instagram-reel');
const {registerEchoReels}=require('./echo-reels');
const {MediaItem}=require('./content');
test('Instagram Reel links are canonicalized and other hosts or content types are rejected',()=>{
 assert.equal(instagramReelUrl('https://www.instagram.com/reel/ABC_123-/?igsh=tracking'),'https://www.instagram.com/reel/ABC_123-/');
 assert.equal(instagramReelUrl('https://instagram.com/reel/ABC'),'https://www.instagram.com/reel/ABC/');
 for(const value of ['https://instagram.com.evil.test/reel/ABC/','javascript:alert(1)','http://instagram.com/reel/ABC/','https://www.instagram.com/p/ABC/','https://user@instagram.com/reel/ABC/','https://www.instagram.com/reels/','https://evil.test/video.mp4','<iframe src="x">'])assert.equal(instagramReelUrl(value),null,value);
});
test('admin adds a link without uploading; only published Reels appear as Instagram embeds',async t=>{
 const rows=[],admin=()=>{},routes={};
 t.mock.method(MediaItem,'create',async data=>{const item={_id:'instagram',updatedAt:new Date(),...data};rows.push(item);return item;});
 t.mock.method(MediaItem,'find',filter=>({select:()=>({sort:()=>({limit:()=>({lean:async()=>rows.filter(row=>row.kind===filter.kind&&row.reel===filter.reel&&row.isPublished===filter.isPublished)})})})}));
 registerEchoReels({post:(path,...handlers)=>routes[path]=handlers,get:(path,handler)=>routes[path]=[handler]},{requireAdmin:admin,Recording:{find:()=>({select:()=>({sort:()=>({limit:()=>({lean:async()=>[]})})})})}});
 assert.equal(routes['/api/admin/reels'][0],admin);
 const run=async(path,body)=>{const res={code:200,set(){return this;},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};await routes[path].at(-1)({body},res);return res;};
 const invalid=await run('/api/admin/reels',{title:'Reel',instagramUrl:'https://evil.test/reel/ABC/'});assert.equal(invalid.code,400);assert.equal(rows.length,0);
 const saved=await run('/api/admin/reels',{title:'My performance',instagramUrl:'https://instagram.com/reel/ABC/?igsh=test'});assert.equal(saved.code,201);assert.equal(rows[0].mediaUrl,'https://www.instagram.com/reel/ABC/');
 let feed=await run('/api/reels');assert.equal(feed.code,200);assert.equal(feed.body.items[0].source,'instagram');assert.equal(feed.body.items[0].instagramUrl,rows[0].mediaUrl);assert.equal(feed.body.items[0].videoUrl,undefined);
 rows[0].isPublished=false;feed=await run('/api/reels');assert.deepEqual(feed.body.items,[]);
});
test('public Reel feed follows saved order ahead of publication timestamps',async t=>{
 const routes={},rows=[{_id:'a'.repeat(24),title:'First',kind:'video',reel:true,isPublished:true,reelOrder:0,mediaUrl:'https://www.instagram.com/reel/First/',updatedAt:new Date('2026-01-01')},{_id:'b'.repeat(24),title:'Second',kind:'video',reel:true,isPublished:true,reelOrder:1,mediaUrl:'https://www.instagram.com/reel/Second/',updatedAt:new Date('2026-12-01')}];
 t.mock.method(MediaItem,'find',()=>({select:()=>({sort:()=>({limit:()=>({lean:async()=>rows})})})}));
 registerEchoReels({post(){},get:(path,handler)=>routes[path]=handler},{requireAdmin(){},Recording:{find:()=>({select:()=>({sort:()=>({limit:()=>({lean:async()=>[]})})})})}});
 let feed;await routes['/api/reels']({}, {set(){return this;},json(value){feed=value;}});assert.deepEqual(feed.items.map(row=>row.title),['First','Second']);
});
