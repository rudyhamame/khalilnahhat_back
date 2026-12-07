const test=require('node:test'),assert=require('node:assert/strict');
const {registerSimulationDrafts}=require('./simulation-drafts');
test('saving a 3D layout requires authenticated administrator authorization before reading or writing',async()=>{
 const routes={},auth=(req,res,next)=>{req.authUser={_id:'client'};next();},admin=(req,res,next)=>req.authUser.isAdmin?next():res.status(403).json({message:'Admin authentication is required.'});
 registerSimulationDrafts({get:(path,...handlers)=>routes.get=handlers,put:(path,...handlers)=>routes.put=handlers},{requireAuth:auth,requireAdmin:admin});
 assert.equal(routes.put[0],auth);assert.equal(routes.put[1],admin);assert.equal(routes.get[0],auth);
 let status=200,continued=false;const req={},res={status(n){status=n;return this;},json(){}};auth(req,res,()=>admin(req,res,()=>{continued=true;}));assert.equal(status,403);assert.equal(continued,false);
 req.authUser.isAdmin=true;admin(req,res,()=>{continued=true;});assert.equal(continued,true);
});
