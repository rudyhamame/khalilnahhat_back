const test = require('node:test');
const assert = require('node:assert/strict');
const { orderChanges } = require('./order-diff');
test('lists only the data atoms that changed', () => {
  const before = { event: { guestCount: 100, startTime: '18:00', venue: { name: 'A', latitude: 1 } }, planning: { x: 1 }, additional: { notes: null } };
  const after = { event: { guestCount: 120, startTime: '18:00', venue: { name: 'B', latitude: 2 } }, planning: { x: 2 }, additional: { notes: 'hi' } };
  assert.deepEqual(orderChanges(before, after), [
    { path: 'additional.notes', from: null, to: 'hi' },
    { path: 'event.guestCount', from: 100, to: 120 },
    { path: 'event.venue.name', from: 'A', to: 'B' },
  ]);
  assert.deepEqual(orderChanges(null, after), []);
});
