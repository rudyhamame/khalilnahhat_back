const {test}=require('node:test');
const assert=require('node:assert/strict');
const {hasPassword}=require('./password-account');

test('password status distinguishes Google-only accounts from accounts with a chosen password',()=>{
 assert.equal(hasPassword({googleSubject:'google',hasPassword:false}),false);
 assert.equal(hasPassword({googleSubject:'google',hasPassword:true}),true);
 assert.equal(hasPassword({hasPassword:false}),false);
});

test('legacy password accounts retain password status without marking Google or guest placeholders as passwords',()=>{
 assert.equal(hasPassword({}),true);
 assert.equal(hasPassword({googleSubject:'google'}),false);
 assert.equal(hasPassword({isGuest:true}),false);
 assert.equal(hasPassword({isGuest:true,hasPassword:true}),true);
});
