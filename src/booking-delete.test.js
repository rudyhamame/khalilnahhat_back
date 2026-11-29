const test = require('node:test');
const assert = require('node:assert/strict');
const { deleteBooking } = require('./quote-lifecycle');

const deps = (log) => ({
  EventBooking: { deleteOne: async (filter) => log.push(['eventBooking', filter]) },
  Meeting: { updateMany: async (filter, patch) => log.push(['meeting', filter, patch.status]) },
  remove: async (filter) => { log.push(['remove', filter]); return { cloudinaryCleanupPending: false }; },
});

test('deleting a booking frees its date and equipment, releases its call and removes it', async () => {
  const log = [];
  const result = await deleteBooking({ externalId: 'ECHO-1', payments: [{ voided: true }] }, deps(log));
  assert.deepEqual(result, { deleted: true, cloudinaryCleanupPending: false });
  assert.deepEqual(log, [['eventBooking', { requestId: 'ECHO-1' }], ['meeting', { bookingRequestId: 'ECHO-1' }, 'open'], ['remove', { externalId: 'ECHO-1' }]]);
});

test('a booking with a recorded payment is refused and nothing is touched', async () => {
  const log = [];
  await assert.rejects(() => deleteBooking({ externalId: 'ECHO-2', payments: [{ voided: false, amountCents: 5000 }] }, deps(log)), (error) => error.status === 409 && /Void them first/.test(error.message));
  assert.deepEqual(log, []);
});

test('whole booking deletion removes shared storage records and its own chat data',async()=>{
 const log=[],booking={externalId:'ECHO-all',userId:'owner',conversation:{draftId:'draft'}};
 const result=await deleteBooking(booking,{...deps(log),StoredFile:{find:async filter=>{assert.deepEqual(filter,{requestId:'ECHO-all'});return [{_id:'file-a'},{_id:'file-b'}];}},removeFile:async filter=>{log.push(['file',filter]);return {cloudinaryCleanupPending:true};},removeOwnedData:async sr=>{assert.equal(sr,booking);log.push(['chat']);}});
 assert.equal(result.deleted,true);assert.equal(result.cloudinaryCleanupPending,true);assert.equal(log.filter(row=>row[0]==='file').length,2);assert.ok(log.some(row=>row[0]==='chat'));
});
test('recorded payments block all shared file and chat cleanup',async()=>{
 let touched=false;await assert.rejects(()=>deleteBooking({externalId:'paid',payments:[{voided:false}]},{StoredFile:{find:async()=>{touched=true;}},removeOwnedData:async()=>{touched=true;}}),{code:'HAS_PAYMENTS'});assert.equal(touched,false);
});
