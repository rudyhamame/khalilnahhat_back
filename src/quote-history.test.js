const {test}=require('node:test');
const assert=require('node:assert/strict');
const {recordQuotePublication}=require('./quote-totals');

test('publishing a revised quote keeps the date of the first quote',()=>{
 const request={quoteRevision:1};
 const first=new Date('2026-11-29T19:27:40.883Z'),second=new Date('2026-11-29T20:51:27.131Z');
 recordQuotePublication(request,first);
 request.quoteRevision=2;
 recordQuotePublication(request,second);
 assert.equal(request.quotedAt,second);
 assert.equal(request.quoteHistory.length,2);
 assert.deepEqual(request.quoteHistory.map(entry=>entry.at),[first,second]);
 assert.deepEqual(request.quoteHistory.map(entry=>entry.quoteRevision),[1,2]);
});

test('a booking quoted before the history existed starts its history at the next publication',()=>{
 const request={quoteRevision:3,quotedAt:new Date('2026-11-29T19:27:40.883Z')};
 recordQuotePublication(request,new Date('2026-11-29T20:51:27.131Z'));
 assert.equal(request.quoteHistory.length,1);
});
