const {test}=require('node:test');
const assert=require('node:assert/strict');
const journey=require('./booking-journey');
const {STATUS}=journey;
const {undoBookingStage}=require('./booking-admin-undo');
const {registerQuoteLifecycle}=require('./quote-lifecycle');
const now=new Date('2026-12-06T12:00:00Z');
function booking(){return {externalId:'one',userId:'client',status:STATUS.CONFIRMED,quoteRevision:4,availabilityAcceptedAt:new Date('2026-12-01'),meetingCompletedAt:new Date('2026-12-02'),quotedAt:new Date('2026-12-03'),acceptedAt:new Date('2026-12-04'),depositSentAt:new Date('2026-12-04T12:00Z'),confirmedAt:new Date('2026-12-05'),items:[{serviceId:'svc-dj',quantity:1,unitPrice:100}],depositAmount:30,taxPercent:0,payments:[{_id:'deposit',amountCents:3000,paidAt:'2026-12-05'},{_id:'balance',amountCents:7000,paidAt:'2026-12-06'}]};}
test('admin can walk back full payment, confirmation, deposit report, acceptance, quote, meeting and availability',()=>{
 const sr=booking();
 assert.throws(()=>undoBookingStage(sr,'paid_in_full',{now}),/payments will be voided/);
 undoBookingStage(sr,'paid_in_full',{now,acknowledgePayments:true});assert.equal(journey.bookingStatusOf(sr),'booked');assert.equal(sr.payments[1].voided,true);assert.equal(sr.payments.length,2);
 assert.equal(undoBookingStage(sr,'booked',{now}).releaseReservation,true);assert.equal(journey.bookingStatusOf(sr),'deposit_paid');assert.equal(sr.payments[0].voided,undefined);
 assert.throws(()=>undoBookingStage(sr,'deposit_paid',{now}),/payments will be voided/);
 undoBookingStage(sr,'deposit_paid',{now,acknowledgePayments:true});assert.equal(journey.bookingStatusOf(sr),'deposit_sent');assert.equal(sr.payments[0].voided,true);
 undoBookingStage(sr,'deposit_sent',{now});assert.equal(journey.bookingStatusOf(sr),'quote_accepted');
 undoBookingStage(sr,'quote_accepted',{now});assert.equal(journey.bookingStatusOf(sr),'quote_ready');assert.ok(sr.quoteHistory[0].acceptedAt);
 undoBookingStage(sr,'quote_ready',{now});assert.equal(journey.bookingStatusOf(sr),'meeting_completed');assert.equal(sr.items[0].unitPrice,null);assert.equal(sr.quoteHistory[0].items[0].unitPrice,100);
 undoBookingStage(sr,'meeting_completed',{now});assert.equal(journey.bookingStatusOf(sr),'available');
 undoBookingStage(sr,'available',{now});assert.equal(journey.bookingStatusOf(sr),'requested');assert.ok(sr.availabilityHistory.length);
 assert.throws(()=>undoBookingStage(sr,'booked',{now}),/no longer active/);
});
test('rewinding a paid booking retains every receipt and requires explicit ledger correction confirmation',()=>{
 const sr=booking(),before=structuredClone(sr);
 assert.throws(()=>undoBookingStage(sr,'available',{now}),/does not issue a refund/);assert.deepEqual(sr,before);
 undoBookingStage(sr,'available',{now,acknowledgePayments:true});assert.equal(journey.bookingStatusOf(sr),'requested');assert.deepEqual(sr.payments.map(p=>p.amountCents),[3000,7000]);assert.ok(sr.payments.every(p=>p.voided));
});
test('admin can reopen a closed booking and undo quote expiry without deleting history',()=>{
 const sr=booking();sr.payments=[];sr.status=STATUS.CANCELLED;sr.cancelledAt=new Date('2026-12-05');sr.declinedBy='admin';
 undoBookingStage(sr,'cancelled',{now});assert.equal(journey.bookingStatusOf(sr),'deposit_sent');assert.equal(sr.declinedBy,'');assert.equal(sr.withdrawalHistory.length,1);
 sr.status=STATUS.EXPIRED;sr.expiresAt=new Date('2026-12-01');
 undoBookingStage(sr,'expired',{now});assert.equal(journey.bookingStatusOf(sr),'quote_ready');assert.ok(sr.expiresAt>now);
});
test('undo endpoint remains admin-only, checks revisions, audits corrections and releases the date after save',async()=>{
 const routes={},admin=()=>{},sr=booking(),calls=[];
 sr.save=async()=>calls.push('saved');
 registerQuoteLifecycle({post:(path,...handlers)=>routes[path]=handlers},{requireAdmin:admin,requireAuth:()=>{},Model:{findOne:async()=>sr},serialize:row=>row,releaseBooking:async id=>calls.push(id)});
 const handlers=routes['/api/service-requests/:id/admin-undo-step'];assert.equal(handlers[0],admin);
 const run=async body=>{const res={code:200,status(code){this.code=code;return this;},json(body){this.body=body;return this;}};await handlers.at(-1)({params:{id:'one'},body},res);return res;};
 assert.equal((await run({stage:'booked',quoteRevision:3})).code,409);assert.deepEqual(calls,[]);
 const result=await run({stage:'booked',quoteRevision:4,stepKey:'booked',stepAt:'2026-12-05'});assert.equal(result.code,200);assert.deepEqual(calls,['saved','one']);assert.equal(sr.adminUndoHistory[0].actorRole,'admin');assert.equal(sr.adminUndoHistory[0].toStage,'deposit_paid');
});
