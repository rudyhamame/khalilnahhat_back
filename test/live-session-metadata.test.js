const {test}=require('node:test');
const assert=require('node:assert/strict');
const {sessionMetadata}=require('../src/recording-session-metadata');
test('recording metadata retains requests and comments without querying a music queue',async()=>{
 const rows=items=>({find(){return {sort(){return this;},lean:async()=>items};}});
 const data=await sessionMetadata('room',{LiveRequest:rows([{externalId:'r',track:'Song',requestStatus:'approved'}]),LiveComment:rows([{_id:'c',name:'Alex',text:'Hello'}])});
 assert.equal(data.session,'room');assert.equal(data.requests[0].track,'Song');assert.equal(data.comments[0].text,'Hello');assert.equal(data.setList,undefined);
});
