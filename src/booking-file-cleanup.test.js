const {test}=require('node:test'),assert=require('node:assert/strict');
const {removedBookingFiles,stripRemovedFiles}=require('./booking-file-cleanup');
test('removed uploads exclude retained files even if moved between reference categories',()=>{
 const before={references:{photos:[{url:'a'},{url:'b'}],files:[{url:'c'}]}},after={references:{photos:[{url:'c'}],files:[{url:'b'}]}};
 assert.deepEqual(removedBookingFiles(before,after),[{url:'a'}]);
});
test('permanently deleted file cannot be restored by undo; unrelated history remains',()=>{
 const history=[{at:new Date('2026-11-29'),before:{references:{photos:[{url:'gone'},{url:'keep'}]}},after:{references:{photos:[]}},changes:[{path:'additional.notes',from:'old',to:'new'}]}];
 const clean=stripRemovedFiles(history,new Set(['gone']));assert.deepEqual(clean[0].before.references.photos,[{url:'keep'}]);assert.deepEqual(clean[0].changes,history[0].changes);assert.ok(clean[0].at instanceof Date);assert.equal(history[0].before.references.photos.length,2);
});
