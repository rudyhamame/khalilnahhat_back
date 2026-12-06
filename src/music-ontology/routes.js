const permanentDeletion=require('../permanent-deletion');
const {z}=require('zod');
const {createService}=require('./service');
const {withoutGenreLanguages}=require('./genre-data');
const MusicRecording=require('./recording-model');
const contract=require('../../contracts/music-ontology.json');
function registerMusicOntology(app,{requireAdmin,service=createService()}={}){
 const admin='/api/admin/music-ontology',pub='/api/music-ontology';
 const elements=require('./work-elements').createWorkElements(service);
 const wrap=fn=>async(req,res)=>{try{await fn(req,res);}catch(e){const status=e instanceof z.ZodError?400:e.code===11000?409:e.status||500;res.status(status).json({message:e instanceof z.ZodError?e.issues[0].message:e.code===11000?'This metadata identity already exists. Select the existing entity.':status<500?e.message:'The music archive could not complete this request.',...(e.status===503?{message:e.message}:{})});if(status>=500)console.error('Music ontology:',e.name,e.code||'',e.stack?.split('\n')[1]||'');}};
 const entity=r=>({...withoutGenreLanguages(r),id:r.externalId,_id:undefined});
 const actor=req=>String(req.user?.externalId||req.user?._id||req.user?.id||'admin');
 const filterSchema=z.object(Object.fromEntries(contract.filters.map(key=>[key,['bpmMin','bpmMax'].includes(key)?z.coerce.number().positive().max(1000).optional():z.string().max(240).optional()]))).strict().refine(f=>f.bpmMin==null||f.bpmMax==null||f.bpmMin<=f.bpmMax,'Minimum BPM cannot exceed maximum BPM.');
 const readFilters=req=>{const f=filterSchema.parse(req.query);if(f.bpmScope&&!['work','recording'].includes(f.bpmScope))throw Object.assign(new Error('Choose work or recording BPM scope.'),{status:400});return f;};
 app.get(`${pub}/contract`,(_req,res)=>res.json(contract));
 // Admin-managed event moments for the client's DJ service form.
 app.get(`${pub}/preset/:key`,wrap(async(req,res)=>res.set('Cache-Control','no-store').json({items:await elements.presetOptions(req.params.key)})));
 for(const [prefix,guards,isAdmin] of [[pub,[],false],[admin,[requireAdmin],true]]){
  app.get(`${prefix}/recordings`,...guards,wrap(async(req,res)=>{const filters=readFilters(req);if(!isAdmin&&(filters.status&&filters.status!=='PUBLISHED'))return res.json({items:[]});res.set('Cache-Control','no-store').json({items:await service.list(isAdmin,filters)});}));
  app.get(`${prefix}/recordings/:id`,...guards,wrap(async(req,res)=>{const item=(await service.list(isAdmin)).find(r=>r.id===req.params.id);if(!item)return res.status(404).json({message:'Recording not found.'});res.set('Cache-Control','no-store').json({item});}));
  app.get(`${prefix}/works`,...guards,wrap(async(_req,res)=>{const ids=isAdmin?(await service.models.Work.find().lean()).map(w=>w.externalId):[];res.set('Cache-Control','no-store').json({items:[...(await service.workMap(ids)).works.values()]});}));
  app.get(`${prefix}/works/:id`,...guards,wrap(async(req,res)=>{if(!isAdmin)return res.status(404).json({message:'Work not found.'});const item=(await service.workMap([req.params.id])).works.get(req.params.id);if(!item)return res.status(404).json({message:'Work not found.'});res.json({item});}));
  app.get(`${prefix}/vocabulary`,...guards,wrap(async(req,res)=>{const query={archived:{$ne:true},kind:{$nin:['concept','lyricist']}};if(req.query.kind){query.kind=z.enum(contract.vocabularyKinds).parse(req.query.kind);}let rows=await service.models.Vocabulary.find(query).sort({name:1}).lean();if(req.query.q){const q=String(req.query.q).toLowerCase().slice(0,240);rows=rows.filter(r=>r.name.toLowerCase().includes(q));}res.set('Cache-Control','no-store').json({items:rows.map(entity)});}));
  app.get(`${prefix}/work-types`,...guards,wrap(async(_req,res)=>res.set('Cache-Control','no-store').json({items:await service.listWorkTypes(isAdmin)})));
  app.get(`${prefix}/vocabulary/:id`,...guards,wrap(async(req,res)=>{const item=await service.models.Vocabulary.findOne({externalId:req.params.id}).lean();if(!item)return res.status(404).json({message:'Metadata entity not found.'});res.json({item:entity(item)});}));
 }
 app.get(`${admin}/work-elements`,requireAdmin,wrap(async(_req,res)=>res.set('Cache-Control','no-store').json({items:await elements.list()})));
 app.get(`${admin}/custom-work-elements`,requireAdmin,wrap(async(_req,res)=>res.set('Cache-Control','no-store').json({items:await elements.listCustom()})));
 app.post(`${admin}/custom-work-elements`,requireAdmin,wrap(async(req,res)=>res.status(201).json({item:await elements.createCustom(req.body)})));
 app.post(`${admin}/custom-work-elements/:id/options`,requireAdmin,wrap(async(req,res)=>res.status(201).json({item:await elements.addCustomOption(req.params.id,req.body)})));
 app.delete(`${admin}/custom-work-elements/:id/options/:optionId`,requireAdmin,wrap(async(req,res)=>res.json({item:await elements.removeCustomOption(req.params.id,req.params.optionId)})));
 app.delete(`${admin}/custom-work-elements/:id`,requireAdmin,wrap(async(req,res)=>{await elements.removeCustom(req.params.id);res.json({ok:true,deleted:true,id:req.params.id});}));
 app.post(`${admin}/work-elements/initialize`,requireAdmin,wrap(async(_req,res)=>{await elements.initialize();res.json({items:await elements.list()});}));
 app.post(`${admin}/work-elements/:key/options`,requireAdmin,wrap(async(req,res)=>{await elements.save(req.params.key,req.body,null,actor(req));res.status(201).json({items:await elements.list()});}));
 app.put(`${admin}/work-elements/:key/options/:id`,requireAdmin,wrap(async(req,res)=>{await elements.save(req.params.key,req.body,req.params.id,actor(req));res.json({items:await elements.list()});}));
 app.delete(`${admin}/work-elements/:key/options/:id`,requireAdmin,wrap(async(req,res)=>{const {revision}=z.object({revision:z.number().int().positive()}).strict().parse(req.body);await elements.remove(req.params.key,req.params.id,revision);res.json({items:await elements.list()});}));
 app.post(`${admin}/vocabulary`,requireAdmin,wrap(async(req,res)=>res.status(201).json({item:entity(await service.saveVocabulary(req.body,null,actor(req)))})));
 app.put(`${admin}/vocabulary/:id`,requireAdmin,wrap(async(req,res)=>res.json({item:entity(await service.saveVocabulary(req.body,req.params.id,actor(req)))})));
 app.post(`${admin}/work-types`,requireAdmin,wrap(async(req,res)=>res.status(201).json({item:await service.saveWorkType(req.body)})));
 app.put(`${admin}/work-types/:id`,requireAdmin,wrap(async(req,res)=>res.json({item:await service.saveWorkType(req.body,req.params.id)})));
 app.patch(`${admin}/work-types/:id/publish`,requireAdmin,wrap(async(req,res)=>res.json({item:await service.publishWorkType(req.params.id,req.body)})));
 app.delete(`${admin}/work-types/:id`,requireAdmin,wrap(async(req,res)=>{await service.deleteWorkType(req.params.id);res.json({ok:true,deleted:true,id:req.params.id});}));
 for(const [name,save] of [['works',service.saveWork],['recordings',service.saveRecording]]){
  for(const [method,suffix] of [['post',''],['put','/:id']])app[method](`${admin}/${name}${suffix}`,requireAdmin,wrap(async(req,res)=>{
   const id=await save(req.body,req.params.id||null,actor(req));
   const item=name==='works'?(await service.workMap([id])).works.get(id):(await service.list(true)).find(r=>r.id===id);
   res.status(method==='post'?201:200).json({item});
  }));
 }
 app.get(`${admin}/recordings/:id/versions`,requireAdmin,wrap(async(req,res)=>res.json({items:(await service.models.Version.find({recordingId:req.params.id}).sort({number:-1}).lean()).map(entity)})));
 app.delete(`${admin}/recordings/:id`,requireAdmin,wrap(async(req,res)=>{
  const schema=z.object({revision:z.number().int().nonnegative(),permanent:z.literal(true)}).strict();
  const {revision}=schema.parse(req.body);
  let deletionKeys=[];
  await service.transaction(async session=>{
   const row=await MusicRecording.findOne({externalId:req.params.id}).session(session);
   if(!row)throw Object.assign(new Error('Recording not found.'),{status:404});
   if((row.revision??0)!==revision)throw Object.assign(new Error('Recording changed. Reload before deleting.'),{status:409});
   await require('../music-archive').Collection.updateMany({recordingIds:row.externalId},{$pull:{recordingIds:row.externalId}},{session});
   const versions=await service.models.Version.find({recordingId:row.externalId}).session(session);
   deletionKeys=await permanentDeletion.prepare([row.toObject(),...versions.map(item=>item.toObject())],{session});
   await service.models.Version.deleteMany({recordingId:row.externalId}).session(session);
   const deleted=await MusicRecording.deleteOne({_id:row._id,externalId:row.externalId,revision:row.revision}).session(session);
   if(deleted.deletedCount!==1||await MusicRecording.exists({externalId:row.externalId}).session(session))throw Object.assign(new Error('Permanent deletion could not be confirmed.'),{status:409});
  });
  const cleanup=await permanentDeletion.finish(deletionKeys);
  res.json({ok:true,deleted:true,id:req.params.id,cloudinaryCleanupPending:cleanup.pending});
 }));

 // Permanently delete a recording's audio and its separated channels from the cloud. The recording stays, as a Draft without audio.
 // Version snapshots are cleared too, otherwise they would still reference the files and block the cloud cleanup (shared files are kept by the normal reference check).
 app.delete(`${admin}/recordings/:id/audio`,requireAdmin,wrap(async(req,res)=>{
  const {revision}=z.object({revision:z.number().int().nonnegative(),permanent:z.literal(true)}).strict().parse(req.body);
  let deletionKeys=[],next=0;
  await service.transaction(async session=>{
   const row=await MusicRecording.findOne({externalId:req.params.id}).session(session);
   if(!row)throw Object.assign(new Error('Recording not found.'),{status:404});
   if((row.revision??0)!==revision)throw Object.assign(new Error('Recording changed. Reload before deleting its audio.'),{status:409});
   const versions=await service.models.Version.find({recordingId:row.externalId}).session(session);
   const owned=[{audioUrl:row.audioUrl,audioMetadata:row.audioMetadata,stems:row.stems},...versions.map(item=>({audioUrl:item.snapshot?.audioUrl,stems:item.snapshot?.stems}))].map(item=>JSON.parse(JSON.stringify(item)));
   deletionKeys=await permanentDeletion.prepare(owned,{session});
   await service.models.Version.updateMany({recordingId:row.externalId},{$set:{'snapshot.audioUrl':'','snapshot.stems':null,'snapshot.audioMetadata':null}},{session});
   row.audioUrl='';row.audioMetadata=null;row.stems=null;row.durationMinutes=null;row.status='DRAFT';row.revision=(row.revision??0)+1;
   for(const atom of row.atoms||[])atom.audioRange=undefined;
   await row.save({session});next=row.revision;
  });
  const cleanup=await permanentDeletion.finish(deletionKeys);
  res.json({ok:true,id:req.params.id,revision:next,status:'DRAFT',cloudinaryCleanupPending:cleanup.pending});
 }));

 return service;
}
module.exports={registerMusicOntology};
