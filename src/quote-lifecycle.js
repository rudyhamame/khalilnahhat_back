const { z } = require('zod');
const { ServiceRequest } = require('./models');
const { sendQuoteExpiryReminder } = require('./brevo');
const { sendBookingDecision, sendBookingRequested } = require('./booking-process-mail');
const { notifyBooking } = require('./booking-events-mail');
const { notificationEmails } = require('./notification-emails');

const DAY_MS = 24 * 60 * 60 * 1000;
const SWEEP_MS = 10 * 60 * 1000;

const {quoteTotals}=require('./quote-totals');
const journey = require('./booking-journey');
const { STATUS } = journey;

const isExpired = (sr) => journey.rule(sr.status).expires && sr.expiresAt && sr.expiresAt <= new Date();

// Expire overdue quotes and send each enabled reminder within its configured window.
async function sweepQuotes({notifications=notificationEmails,Model=ServiceRequest,send=sendQuoteExpiryReminder,clock=Date.now,notify=notifyBooking} = {}) {
  const now = new Date(clock());
  const expiring = typeof Model.find === 'function' ? await Model.find({ status: { $in: journey.statusesWhere('expires') }, expiresAt: { $lte: now } }) : [];
  await Model.updateMany({ status: { $in: journey.statusesWhere('expires') }, expiresAt: { $lte: now } }, { status: STATUS.EXPIRED });
  for (const sr of expiring) { sr.status = STATUS.EXPIRED; void notify(sr, 'booking-quote-expired'); }
  const rule = await notifications.get('quote-expiry-reminder');
  if (!rule.enabled) return;
  const due = await Model.find({
    status: { $in: journey.statusesWhere('awaitingClient') }, reminderSentAt: null, expiresAt: { $gt: now, $lte: new Date(now.getTime() + rule.leadHours * 60 * 60 * 1000) },
  });
  for (const sr of due) {
    try {
      const r = await send(sr, sr.expiresAt);
      if (r.sent) await Model.updateOne({ _id: sr._id }, { reminderSentAt: new Date(clock()) });
    } catch (e) {
      console.error('Quote reminder failed:', e);
    }
  }
}

// Permanently removes a booking, and with it everything the client sees of it. It also releases what the booking held: its date and
// equipment (the confirmed-booking record) and any call booked for it. Uploaded files are cleaned up by the shared permanent-deletion path.
// A booking with recorded payments is refused: void them first, so a financial record is never lost by accident.
async function deleteBooking(sr, { EventBooking, Meeting, remove, StoredFile, removeFile, removeOwnedData }, { includePayments = false } = {}) {
  // Recorded payments block a delete unless the administrator explicitly confirms deleting the booking together with them.
  if (!includePayments && (sr.payments || []).some((payment) => !payment.voided)) throw Object.assign(new Error('This booking has recorded payments. Void them first, then delete it.'), { status: 409, code: 'HAS_PAYMENTS' });
  let fileCleanupPending=false;
  if(StoredFile){
    const files=await StoredFile.find({requestId:sr.externalId});
    for(const file of files){const removed=await removeFile({_id:file._id,requestId:sr.externalId});if(!removed)throw Object.assign(new Error('A shared file changed while deleting the booking. Please retry.'),{status:409});fileCleanupPending ||= Boolean(removed.cloudinaryCleanupPending);}
  }
  await EventBooking.deleteOne({ requestId: sr.externalId });
  await Meeting.updateMany({ bookingRequestId: sr.externalId }, { status: 'open', bookedBy: null, bookedByName: '', bookedByEmail: '', topic: '', bookingRequestId: null, callMethod: '', contactPhone: '', reminderSentAt: null });
  if(removeOwnedData)await removeOwnedData(sr);
  const removed = await remove({ externalId: sr.externalId });
  return { deleted: Boolean(removed), cloudinaryCleanupPending: Boolean(removed?.cloudinaryCleanupPending)||fileCleanupPending };
}

function registerQuoteLifecycle(app, { requireAuth, requireAdmin, serialize, Model = ServiceRequest, sendDecision = sendBookingDecision, sendRequested = sendBookingRequested, notify = notifyBooking, deleteRequest, endCompletedAppointment = booking => require('./booking-meeting').endCompletedAppointment(booking), releaseBooking = id => require('./payments').EventBooking.deleteOne({requestId:id}), loadServiceCatalog = () => require('./setup-catalog').list(), loadEquipment = () => require('./equipment').Equipment.find({isActive:true}).lean() }) {
  const find = (id) => Model.findOne({ externalId: id });
  const notFound = (res) => res.status(404).json({ message: 'Service request not found.' });
  const own = (req, sr) => sr && String(sr.userId) === String(req.authUser._id);
  const removeBooking=deleteRequest||((sr,options)=>{
    const {EventBooking}=require('./payments'),{Meeting}=require('./meetings'),permanent=require('./permanent-deletion');
    const {StoredFile}=require('./mobile-admin');
    return deleteBooking(sr,{EventBooking,Meeting,StoredFile,removeOwnedData:require('./booking-owned-data').removeBookingOwnedData,removeFile:filter=>permanent.remove(StoredFile,filter),remove:filter=>permanent.remove(Model,filter)},options);
  });
  app.post('/api/service-requests/:id/client-delete',requireAuth,async(req,res)=>{
    const sr=await find(req.params.id);
    if(!own(req,sr))return notFound(res);
    if(sr.depositSentAt&&!(sr.payments||[]).some(payment=>!payment.voided)||journey.rule(sr.status).isBooked)return res.status(409).json({code:'DEPOSIT_LOCKED',message:'Contact the team to change or cancel a booking after sending the deposit.'});
    if(req.body?.confirmation!=='DELETE')return res.status(400).json({message:'Confirm that you want to permanently delete this booking.'});
    try{return res.json(await removeBooking(sr,{includePayments:false}));}
    catch(error){if(error.status===409)return res.status(409).json({message:error.message,code:error.code});throw error;}
  });


  app.post('/api/service-requests/:id/admin-review', requireAdmin, async (req, res) => {
    const parsed = z.object({ decision: z.enum(['accept', 'decline', 'unavailable']), reason:z.string().trim().max(2000).optional(), quoteRevision:z.number().int().nonnegative().optional() }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({message:'Choose an availability decision and a valid reason.'});
    if(parsed.data.decision==='unavailable'&&!parsed.data.reason)return res.status(400).json({message:'Explain why the requested date and time are not available.'});
    const sr = await find(req.params.id);
    if (!sr) return notFound(res);
    if(!journey.rule(sr.status).repriceable||(sr.payments||[]).some(p=>!p.voided))return res.status(409).json({message:'Availability cannot be changed for a paid or closed booking.'});
    if(parsed.data.quoteRevision!==undefined&&parsed.data.quoteRevision!==(sr.quoteRevision||0))return res.status(409).json({message:'The booking changed. Reload before informing availability.'});
    const availability=require('./booking-availability'),previous=availability.availabilityFor(sr);
    if(parsed.data.decision==='accept'&&previous.status==='available')return res.status(409).json({message:'Availability has already been confirmed for this date and time.'});
    const fresh=require('./fresh-booking-quote');
    if(fresh.needsFreshQuote(sr)){fresh.archiveQuote(sr);fresh.clearQuote(sr);sr.status=STATUS.PENDING;sr.quoteRevision=(sr.quoteRevision||0)+1;}
    // The earlier confirmation stays in the booking status even when a modification made it stale (nothing is deleted).
    { const priorAt=sr.availabilityAcceptedAt||sr.availabilityUnavailableAt; if(priorAt&&!(sr.availabilityHistory||[]).some(entry=>new Date(entry.informedAt).getTime()===new Date(priorAt).getTime()))sr.availabilityHistory=[...(sr.availabilityHistory||[]),{status:sr.availabilityAcceptedAt?'available':'unavailable',reason:sr.availabilityReason||'',informedAt:priorAt,window:sr.availabilityWindow,changedAt:new Date()}]; }
    if (parsed.data.decision === 'accept') {sr.availabilityAcceptedAt = new Date();sr.availabilityUnavailableAt=null;sr.availabilityReason='';}
    else if(parsed.data.decision==='unavailable'){
      sr.availabilityAcceptedAt=null;sr.availabilityUnavailableAt=new Date();sr.availabilityReason=parsed.data.reason;
      sr.status=STATUS.PENDING;sr.acceptedAt=null;sr.expiresAt=null;sr.reminderSentAt=null;
    }else{sr.status=STATUS.CANCELLED;sr.declinedBy='admin';sr.cancelledAt=new Date();}
    sr.availabilityWindow=availability.windowKey(sr);
    if(parsed.data.decision!=='accept')sr.quoteRevision=(sr.quoteRevision||0)+1;
    try{await sr.save();}catch(error){if(error.name==='VersionError')return res.status(409).json({message:'The booking changed. Reload before continuing.'});throw error;}
    const decision=parsed.data.decision==='accept'?'available':parsed.data.decision==='unavailable'?'unavailable':'declined';
    const mail = await sendDecision(sr, decision).catch(() => ({sent:false}));
    return res.json({item:serialize(sr,true), notificationSent:!!mail.sent});
  });

  // Human confirmation also covers meetings held by phone or outside the online room.
  app.post('/api/service-requests/:id/meeting-completed', requireAdmin, async (req, res) => {
    const parsed=z.object({quoteRevision:z.number().int().nonnegative()}).safeParse(req.body);
    if(!parsed.success)return res.status(400).json({message:'Provide the current booking revision.'});
    const sr=await find(req.params.id);
    if(!sr)return notFound(res);
    if(parsed.data.quoteRevision!==(sr.quoteRevision||0))return res.status(409).json({message:'The booking changed. Reload before confirming the meeting.'});
    const facts=journey.rule(sr.status);
    if(!facts.repriceable||facts.showsPrices||(sr.payments||[]).some(payment=>!payment.voided))return res.status(409).json({message:'Meeting completion can only be confirmed before the quote is sent.'});
    try{require('./booking-availability').requireAvailability(sr);}catch(error){return res.status(error.status).json({message:error.message,code:error.code});}
    if(require('./booking-meeting').meetingCompleted(sr)){await endCompletedAppointment(sr);return res.status(409).json({message:'The meeting is already confirmed as completed.'});}
    sr.meetingCompletedAt=new Date();sr.meetingCompletedBy=String(req.authUser?._id||'');
    sr.meetingCompletionHistory=[...(sr.meetingCompletionHistory||[]),{completedAt:sr.meetingCompletedAt,confirmedBy:sr.meetingCompletedBy}];
    sr.quoteRevision=(sr.quoteRevision||0)+1;
    try{await sr.save();}catch(error){if(error.name==='VersionError')return res.status(409).json({message:'The booking changed. Reload before continuing.'});throw error;}
    await endCompletedAppointment(sr);
    const mail=await sendDecision(sr,'meeting_completed').catch(()=>({sent:false}));
    return res.json({item:serialize(sr,true),notificationSent:!!mail.sent});
  });

  app.post('/api/service-requests/:id/admin-undo-step', requireAdmin, async (req,res) => {
    const {STAGES,undoBookingStage}=require('./booking-admin-undo');
    const parsed=z.object({stage:z.enum(STAGES),quoteRevision:z.number().int().nonnegative(),acknowledgePayments:z.boolean().optional(),stepKey:z.string().max(100).optional(),stepAt:z.coerce.date().optional()}).safeParse(req.body);
    if(!parsed.success)return res.status(400).json({message:'Choose a step and provide the current booking revision.'});
    const sr=await find(req.params.id);if(!sr)return notFound(res);
    if(parsed.data.quoteRevision!==(sr.quoteRevision||0))return res.status(409).json({message:'The booking changed. Reload before undoing a step.'});
    let result;
    try{result=undoBookingStage(sr,parsed.data.stage,parsed.data);}catch(error){if(error.status)return res.status(error.status).json({message:error.message});throw error;}
    sr.adminUndoHistory=[...(sr.adminUndoHistory||[]),{...result.audit,stepKey:parsed.data.stepKey,stepAt:parsed.data.stepAt}];
    try{await sr.save();}catch(error){if(error.name==='VersionError')return res.status(409).json({message:'The booking changed. Reload before continuing.'});throw error;}
    if(result.releaseReservation)await releaseBooking(sr.externalId);
    return res.json({item:serialize(sr,true)});
  });

  // Admin steps a booking back one stage: quote ready -> availability confirmed ("available"), or availability -> requested.
  // Refused once a payment is recorded (same rule as admin-review), so a booked/paid request is never rolled back.
  app.post('/api/service-requests/:id/step-back', requireAdmin, async (req, res) => {
    const parsed = z.object({ to: z.enum(['available', 'requested']), quoteRevision: z.number().int().nonnegative().optional() }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Choose a stage to go back to.' });
    const sr = await find(req.params.id);
    if (!sr) return notFound(res);
    if (!journey.rule(sr.status).repriceable || (sr.payments || []).some(p => !p.voided)) return res.status(409).json({ message: 'A paid, booked or closed booking cannot be taken back.' });
    if (parsed.data.quoteRevision !== undefined && parsed.data.quoteRevision !== (sr.quoteRevision || 0)) return res.status(409).json({ message: 'The booking changed. Reload before continuing.' });
    const availability = require('./booking-availability'), previous = availability.availabilityFor(sr);
    if (parsed.data.to === 'available' && (previous.status !== 'available' || !journey.rule(sr.status).showsPrices)) return res.status(409).json({ message: 'Only a booking with a quote ready can go back to availability.' });
    if (parsed.data.to === 'requested' && !previous.informedAt) return res.status(409).json({ message: 'This booking is already at the requested stage.' });
    if (previous.informedAt) sr.availabilityHistory = [...(sr.availabilityHistory || []), { ...previous, window: sr.availabilityWindow, changedAt: new Date() }];
    if (parsed.data.to === 'requested') { sr.availabilityAcceptedAt = null; sr.availabilityUnavailableAt = null; sr.availabilityReason = ''; }
    sr.status = STATUS.PENDING; sr.acceptedAt = null; sr.depositSentAt = null; sr.expiresAt = null; sr.reminderSentAt = null; sr.changeRequestedAt = null;
    sr.quoteRevision = (sr.quoteRevision || 0) + 1; // stale client accept/negotiate calls on the withdrawn quote fail
    try { await sr.save(); } catch (error) { if (error.name === 'VersionError') return res.status(409).json({ message: 'The booking changed. Reload before continuing.' }); throw error; }
    void notify(sr, parsed.data.to === 'requested' ? 'booking-step-back-requested' : 'booking-step-back-available');
    return res.json({ item: serialize(sr, true) });
  });

  // The client edits ONE data atom of their own booking. Atoms that change what was priced or checked (date, time, venue, guests, event type)
  // send the booking back for a new availability check and withdraw the quote, only after the client acknowledges it; they are refused once a payment exists.
  // Rental quantities are saved here too, with catalog validation and a fresh availability check.
  const eventOrder = require('./event-order');
  const SERVICE_CHOICES = new Map([['music.djRequested','dj'],['music.mcRequested','mc']]);
  const READ_ONLY = new Set(['customer.email', 'event.venue.latitude', 'event.venue.longitude', 'event.venue.source', 'event.venue.sourceId', 'event.venue.sourceAttribution']);
  const AFFECTS_AVAILABILITY = path => Boolean(eventOrder.serviceChoiceField(path))||/^event\.(type|title|date|startTime|endTime|guestCount|venue\.|setup\.)/.test(path);
  // One handler for both: the owner edits their own booking; an administrator edits any booking from the admin Booking pages.
  const orderEdit = (admin) => async (req, res) => {
    const patchSchema=z.object({path:z.string().max(140),value:z.any(),place:z.record(z.any()).optional()});
    const parsed=z.object({path:z.string().max(140).optional(),value:z.any().optional(),patches:z.array(patchSchema).min(1).max(100).optional(),quoteRevision:z.number().int().nonnegative().optional(),acknowledgeReset:z.boolean().optional(),place:z.record(z.any()).optional(),countsAsModification:z.boolean().optional()}).refine(body=>Boolean(body.path)!==Boolean(body.patches)&&(!body.patches||body.quoteRevision!==undefined)).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Choose details and their new values.' });
    const patches=(parsed.data.patches||[{path:parsed.data.path,value:parsed.data.value,place:parsed.data.place}]).map(patch=>({...patch,value:patch.path==='event.venue.postalCode'&&typeof patch.value==='string'?patch.value.toUpperCase():patch.value}));
    if(new Set(patches.map(patch=>patch.path)).size!==patches.length)return res.status(400).json({message:'Each booking detail can appear only once.'});
    const sr = await find(req.params.id);
    if (!admin && !own(req, sr)) return notFound(res);
    if (!sr) return notFound(res);
    if (!sr.order || sr.status === STATUS.CANCELLED) return res.status(409).json({ message: 'This booking can no longer be edited.' });
    for(const {path,value} of patches){
      if(path==='event.venue.country')return res.status(400).json({message:'The country is fixed to Canada.'});
      const field = eventOrder.orderField(path);
      if (!field || field.internal || READ_ONLY.has(path) || path.startsWith('customer.')) return res.status(400).json({ message: 'Personal info comes from your account. Change it in your account, not in the booking.' });
      if (!eventOrder.validValue(field, value)) return res.status(400).json({ message: 'That value is not valid for this detail.', fields:[path] });
    }
    const customChanges=patches.filter(patch=>eventOrder.serviceChoiceField(patch.path));
    if(customChanges.some(patch=>patch.path.endsWith('.requested')&&patch.value===true)){
      try{const live=await loadServiceCatalog();eventOrder.registerServiceChoiceFields(live);
        if(customChanges.some(patch=>patch.path.endsWith('.requested')&&patch.value===true&&!live.some(row=>row.id===patch.path.split('.')[2]&&row.serviceType==='offering'&&row.isActive!==false)))return res.status(400).json({message:'This service is no longer published. Review your services before adding it.'});
      }catch{return res.status(503).json({message:'Services are temporarily unavailable. Please retry.'});}
    }
    if (parsed.data.quoteRevision !== undefined && parsed.data.quoteRevision !== (sr.quoteRevision || 0)) return res.status(409).json({ message: 'The booking changed. Reload before editing.' });
    if(!admin&&sr.depositSentAt&&!(sr.payments||[]).some(payment=>!payment.voided))return res.status(409).json({code:'DEPOSIT_LOCKED',message:'Wait for the team to verify the deposit before changing this booking.'});
    const revisionBefore=sr.quoteRevision||0;
    const availability = require('./booking-availability'), previous = availability.availabilityFor(sr);
    const affectsAvailability = patches.some(({path})=>AFFECTS_AVAILABILITY(path)||path==='equipment'||path==='services'||path==='rental.requested'||SERVICE_CHOICES.has(path));
    const rentalDisabled=patches.some(patch=>patch.path==='rental.requested'&&patch.value!==true);
    const equipmentPatch=rentalDisabled?{path:'equipment',value:[]}:patches.find(patch=>patch.path==='equipment');
    const servicePatches=patches.filter(patch=>SERVICE_CHOICES.has(patch.path)||patch.path==='services'||patch.path==='rental.requested'||eventOrder.serviceChoiceField(patch.path)&&patch.path.endsWith('.requested'));
    if(servicePatches.length&&(journey.rule(sr.status).isBooked||sr.status===STATUS.ACCEPTED))return res.status(409).json({message:'Contact us to change services after accepting the quote.'});
    // Every modification of an unpaid, open booking requires a fresh availability check and quote.
    const freshQuote=journey.rule(sr.status).repriceable&&!journey.rule(sr.status).isBooked&&!(sr.payments||[]).some(p=>!p.voided);
    const reset = freshQuote && Boolean(previous.informedAt || journey.rule(sr.status).showsPrices);
    if (affectsAvailability && (sr.payments || []).some(p => !p.voided)) return res.status(409).json({ message: 'This detail changes your date, venue or event. Contact us to change it after a payment.' });
    if (equipmentPatch && (journey.rule(sr.status).isBooked || sr.status === STATUS.ACCEPTED)) return res.status(409).json({message:'Contact us to change equipment after accepting the quote.'});
    let equipmentItems;
    if (equipmentPatch) {
      try {
        const catalog = equipmentPatch.value.length?await loadEquipment():[];
        equipmentItems = require('./quote-validation').normalizeQuoteItems(equipmentPatch.value.map(item=>({serviceId:item.id,quantity:item.quantity})),catalog);
        for (const item of equipmentItems) {
          const stock = require('./equipment-stock').stockView(catalog.find(row=>row.slug===item.serviceId));
          if (stock.availabilityStatus === 'unavailable' || stock.availableQuantity !== null && item.quantity > stock.availableQuantity) throw new Error(`${item.name} exceeds the available stock.`);
        }
      } catch(error) { return res.status(400).json({message:error.message}); }
    }
    const next = eventOrder.normalizeEventOrder(sr.order.toObject ? sr.order.toObject() : sr.order);
    for(const {path,value,place} of patches){
      const keys = path.split('.'); let target = next; for (const key of keys.slice(0, -1)) target = target[key] = target[key] && typeof target[key] === 'object' ? target[key] : {};
      target[keys.at(-1)] = path==='equipment' ? equipmentItems.map(item=>({id:item.serviceId,name:item.name,quantity:item.quantity})) : value;
      // Address metadata can only be set together with a searched venue.
      if (path === 'event.venue.name' && place) { target.addressDetails=null; for (const k of ['address', 'city', 'postalCode', 'country', 'source', 'sourceId', 'sourceAttribution']) if (typeof place[k] === 'string') target[k] = (k === 'postalCode' ? place[k].toUpperCase() : place[k]).slice(0, 240); for (const k of ['latitude', 'longitude']) if (Number.isFinite(place[k])) target[k] = place[k]; }
    }
    for(const {path,value} of servicePatches){if(path==='services'){next.services=value||[];next.music={...next.music,djRequested:(value||[]).includes('dj'),mcRequested:(value||[]).includes('mc')};}else if(SERVICE_CHOICES.has(path)){const id=SERVICE_CHOICES.get(path);next.music={...next.music,[path.split('.')[1]]:value};next.services=value===true?[...new Set([...(next.services||[]),id])]:(next.services||[]).filter(service=>service!==id);}}
    if(rentalDisabled){next.equipment=[];next.services=(next.services||[]).filter(id=>['dj','mc'].includes(id));}
    if (equipmentItems) next.rental = {...next.rental,requested:equipmentItems.length>0};
    // Equipment Rental is a real service: it is in the services list exactly while the rental question is answered yes.
    next.services = next.rental?.requested===true ? [...new Set([...(next.services||[]),'rental'])] : (next.services||[]).filter(id=>id!=='rental');
    next.event.venue.country='Canada';
    if(!require('./booking-file-links').ownsBookingFiles(next,req.authUser))return res.status(403).json({message:'These files do not belong to your account.'});
    next.event.venue.postalCode=next.event.venue.postalCode?eventOrder.formatPostalCode(next.event.venue.postalCode):null;
    if(next.additional?.voucherCode)next.additional.voucherCode=next.additional.voucherCode.trim().toUpperCase();
    if(next.event.venue.postalCode&&!eventOrder.validPostalCode(next.event.venue.postalCode))return res.status(400).json({message:'Enter a valid Canadian postal code (for example M5S 2C6).'});
    const errors = eventOrder.validateEventOrder(next);
    if (errors.length) return res.status(400).json({ message: 'That change leaves the booking incomplete or invalid.', fields: errors });
    const legacy = require('./quote-validation').eventSchema.safeParse(eventOrder.orderToLegacy(next));
    if (!legacy.success) return res.status(400).json({ message: 'Event details failed validation.' });
    if(JSON.stringify(next)===JSON.stringify(sr.order.toObject ? sr.order.toObject() : sr.order))return res.json({item:serialize(sr,admin),reset:false});
    if (reset && !parsed.data.acknowledgeReset) return res.status(409).json({ code: 'RESET_REQUIRED', message: 'Submitting these changes sends your booking back for a new availability check and withdraws the current quote.' });
    const {removedBookingFiles,stripRemovedFiles}=require('./booking-file-cleanup');
    if(freshQuote)require('./fresh-booking-quote').archiveQuote(sr);
    const removedFiles=removedBookingFiles(sr.order,next);
    const cleanupKeys=removedFiles.length?await require('./permanent-deletion').prepare(removedFiles):[];
    // One history entry per Save modification: the order before it and, once its edits are in, the order after it. Undo reverts just that entry's changes.
    let history = [...(sr.modificationHistory || [])];
    if (parsed.data.patches || parsed.data.countsAsModification !== false) {
      history = history.slice(-19).concat({ at: new Date(), actorRole: admin ? 'admin' : 'client', actorId: String(req.authUser?._id || ''), before: structuredClone(sr.order.toObject ? sr.order.toObject() : sr.order), event: structuredClone(sr.event?.toObject ? sr.event.toObject() : sr.event), after: null });
      sr.modificationCount = (sr.modificationCount || 0) + 1;
    }
    if (history.length) history[history.length - 1] = { ...history.at(-1), after: structuredClone(next) };
    sr.modificationHistory = removedFiles.length?stripRemovedFiles(history,new Set(removedFiles.map(file=>file.url))):history;
    if (equipmentItems) {
      const prices = new Map((sr.items||[]).map(item=>[item.serviceId,item.unitPrice]));
      sr.items = [...(sr.items||[]).filter(item=>item.serviceId.startsWith('svc-')), ...equipmentItems.map(item=>({...item,unitPrice:prices.get(item.serviceId) ?? null}))];
      // An old price offer cannot be adopted over a newly edited selection.
      if (sr.negotiation && !sr.negotiation.resolvedAt) sr.negotiation = {...(sr.negotiation.toObject ? sr.negotiation.toObject() : sr.negotiation),resolvedAt:new Date(),withdrawn:true};
      sr.negotiationRevision = (sr.negotiationRevision||0)+1;
      if (!reset) sr.quoteRevision = (sr.quoteRevision||0)+1;
    }
    if(servicePatches.length||equipmentItems){
      sr.items=(sr.items||[]).filter(item=>!item.serviceId.startsWith('svc-')||['svc-dj','svc-mc','svc-rental','svc-general'].includes(item.serviceId)); // old equipment-group lines (svc-sound...) are not services
      const ids=(rentalDisabled||equipmentItems||patches.some(patch=>patch.path==='services'||patch.path==='rental.requested'))?eventOrder.fields.find(field=>field.key==='services').options:[...SERVICE_CHOICES.values()];
      for(const id of ids){const serviceId=`svc-${id}`;
        if(!(next.services||[]).includes(id))sr.items=(sr.items||[]).filter(item=>item.serviceId!==serviceId);
        else if(!(sr.items||[]).some(item=>item.serviceId===serviceId))sr.items=[...(sr.items||[]),{serviceId,name:eventOrder.optionName('services',id),category:'service',quantity:1,unitPrice:null}];
      }
    }
    if(parsed.data.patches&&!reset&&!equipmentItems)sr.quoteRevision=(sr.quoteRevision||0)+1;
    sr.order = next; sr.event = legacy.data; sr.modifiedAt = new Date();
    // A modified booking starts a fresh quote cycle: the offer (and its revision review) belongs to the old version, so it is archived in the history (the timeline keeps it) and no longer travels with the booking.
    if(sr.negotiation){
      const closed=sr.negotiation.resolvedAt?(sr.negotiation.toObject?sr.negotiation.toObject():sr.negotiation):{...(sr.negotiation.toObject?sr.negotiation.toObject():sr.negotiation),resolvedAt:new Date(),withdrawn:true};
      sr.negotiationHistory=(sr.negotiationHistory||[]).map(entry=>entry.revision===closed.revision?closed:entry);
      sr.negotiation=undefined;
    }
    if (reset) {
      if (previous.informedAt) sr.availabilityHistory = [...(sr.availabilityHistory || []), { ...previous, window: sr.availabilityWindow, changedAt: new Date() }];
      sr.availabilityAcceptedAt = null; sr.availabilityUnavailableAt = null; sr.availabilityReason = ''; sr.availabilityWindow = '';
      sr.status = STATUS.PENDING; sr.acceptedAt = null; sr.depositSentAt = null; sr.expiresAt = null; sr.reminderSentAt = null; sr.quoteRevision = (sr.quoteRevision || 0) + 1;
    }
    if(freshQuote){require('./fresh-booking-quote').clearQuote(sr);sr.quoteRevision=revisionBefore+1;}
    try { await sr.save(); } catch (error) { if (error.name === 'VersionError') return res.status(409).json({ message: 'The booking changed. Reload before continuing.' }); throw error; }
    const cleanup=cleanupKeys.length?await require('./permanent-deletion').finish(cleanupKeys):{pending:false};
    // A client's modification sends no notification email.
    return res.json({ item: serialize(sr, admin), reset,cloudinaryCleanupPending:cleanup.pending });
  };
  app.post('/api/service-requests/:id/order-edit', requireAuth, orderEdit(false));
  app.post('/api/service-requests/:id/admin-order-edit', requireAdmin, orderEdit(true));

  // Reverts ONE saved modification (by its position in the list; the newest that can be undone when none is given). It stays in the list, struck through.
  const changedPaths = (before, after) => { const out = []; const walk = (x, y, path) => {
    if (x && y && typeof x === 'object' && typeof y === 'object' && !Array.isArray(x) && !Array.isArray(y)) { for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) walk(x[key], y[key], path ? `${path}.${key}` : key); }
    else if (path && JSON.stringify(x) !== JSON.stringify(y)) out.push(path);
  }; walk(before, after, ''); return out; };
  const valueAt = (source, path) => path.split('.').reduce((node, key) => (node && typeof node === 'object' ? node[key] : undefined), source);
  const undoModification = admin => async (req, res) => {
    const sr = await find(req.params.id);
    if (!sr||!admin&&!own(req, sr)) return notFound(res);
    if(admin&&req.body?.quoteRevision!==(sr.quoteRevision||0))return res.status(409).json({message:'The booking changed. Reload before undoing a modification.'});
    const history = [...(sr.modificationHistory || [])];
    const before = (entry) => entry.before || entry.order; // entries saved by the first version kept only "order"
    let index = Number.isInteger(req.body?.index) ? req.body.index : -1;
    if (index < 0) history.forEach((entry, i) => { if (!entry.undoneAt && entry.source!=='personal-info' && before(entry)) index = i; });
    const entry = history[index];
    if (!entry || entry.undoneAt || !before(entry) || !admin&&sr.status === STATUS.CANCELLED) return res.status(409).json({ message: 'There is no modification to undo.' });
    if(!admin&&entry.source==='personal-info')return res.status(409).json({message:'Personal info can only be changed from the Personal info tab.'});
    if (!admin&&(sr.depositSentAt || (sr.payments || []).some(p => !p.voided))) return res.status(409).json({ message: 'This booking has a deposit report or payment. Contact us to change it.' });
    const after = entry.after || (history[index + 1] && before(history[index + 1])) || (sr.order.toObject ? sr.order.toObject() : sr.order);
    const next = eventOrder.normalizeEventOrder(sr.order.toObject ? sr.order.toObject() : sr.order);
    for (const path of changedPaths(before(entry), after)) { // put back only what this modification changed
      const keys = path.split('.'); let target = next; for (const key of keys.slice(0, -1)) target = target[key] = target[key] && typeof target[key] === 'object' ? target[key] : {};
      const old = valueAt(before(entry), path); target[keys.at(-1)] = old === undefined ? null : structuredClone(old);
    }
    if (eventOrder.validateEventOrder(next).length) return res.status(409).json({ message: 'Undoing that would leave the booking incomplete. Undo the later changes first.' });
    const legacy = require('./quote-validation').eventSchema.safeParse(eventOrder.orderToLegacy(next));
    if (!legacy.success) return res.status(409).json({ message: 'Event details failed validation.' });
    if (JSON.stringify(next.equipment) !== JSON.stringify(sr.order.equipment)) {
      if (!admin&&(journey.rule(sr.status).isBooked || sr.status === STATUS.ACCEPTED)) return res.status(409).json({message:'Contact us to change equipment after accepting the quote.'});
      let items;
      try {
        const catalog=await loadEquipment();
        items=require('./quote-validation').normalizeQuoteItems(next.equipment.map(item=>({serviceId:item.id,quantity:item.quantity})),catalog);
        for(const item of items){const stock=require('./equipment-stock').stockView(catalog.find(row=>row.slug===item.serviceId));if(stock.availabilityStatus==='unavailable'||stock.availableQuantity!==null&&item.quantity>stock.availableQuantity)throw new Error(`${item.name} exceeds the available stock.`);}
      } catch(error){return res.status(409).json({message:error.message});}
      const prices=new Map((sr.items||[]).map(item=>[item.serviceId,item.unitPrice]));
      sr.items=[...(sr.items||[]).filter(item=>item.serviceId.startsWith('svc-')),...items.map(item=>({...item,unitPrice:prices.get(item.serviceId)??null}))];
      sr.status=STATUS.PENDING;sr.acceptedAt=null;sr.expiresAt=null;sr.reminderSentAt=null;
      sr.availabilityAcceptedAt=null;sr.availabilityUnavailableAt=null;sr.availabilityReason='';sr.availabilityWindow='';
      sr.quoteRevision=(sr.quoteRevision||0)+1;
    }
    let adminUndo;
    if(admin){try{adminUndo=require('./booking-admin-undo').undoBookingStage(sr,'available',{resetBooking:true,acknowledgePayments:req.body?.acknowledgePayments===true});}catch(error){return res.status(error.status||409).json({message:error.message});}sr.adminUndoHistory=[...(sr.adminUndoHistory||[]),{...adminUndo.audit,stepKey:`modified-${index}`,stepAt:entry.at}];}
    history[index] = { ...(entry.toObject?entry.toObject():entry), undoneAt: new Date(), undoneByRole:admin?'admin':'client' };
    sr.order = next; sr.event = legacy.data; sr.modificationHistory = history; sr.modificationCount = Math.max(0, (sr.modificationCount || 1) - 1);
    sr.modifiedAt = history.some((item) => !item.undoneAt) ? new Date() : null; // everything undone: the booking is no longer "modified"
    try { await sr.save(); } catch (error) { if (error.name === 'VersionError') return res.status(409).json({ message: 'The booking changed. Reload before continuing.' }); throw error; }
    if(adminUndo?.releaseReservation)await releaseBooking(sr.externalId);
    return res.json({ item: serialize(sr, admin) });
  };
  app.post('/api/service-requests/:id/undo-modification',requireAuth,undoModification(false));
  app.post('/api/service-requests/:id/admin-undo-modification',requireAdmin,undoModification(true));

  app.post('/api/service-requests/:id/reschedule-request',requireAuth,async(req,res)=>{
    const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>!Number.isNaN(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value);
    const time=z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
    const parsed=z.object({date,startTime:time,endTime:time,quoteRevision:z.number().int().nonnegative()}).strict().safeParse(req.body);
    if(!parsed.success||parsed.data.startTime===parsed.data.endTime)return res.status(400).json({message:'Choose a valid date, start time and end time.'});
    const sr=await find(req.params.id);if(!own(req,sr))return notFound(res);
    const availability=require('./booking-availability'),previous=availability.availabilityFor(sr);
    if(previous.status!=='unavailable'||!journey.rule(sr.status).repriceable||(sr.payments||[]).some(p=>!p.voided))return res.status(409).json({message:'A different date can only be requested after the current date is marked not available.'});
    if(parsed.data.quoteRevision!==(sr.quoteRevision||0))return res.status(409).json({message:'The booking changed. Reload before choosing another date.'});
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    if(parsed.data.date<today)return res.status(400).json({message:'Choose today or a future date.'});
    const next={...availability.windowFor(sr),date:parsed.data.date,startTime:parsed.data.startTime,endTime:parsed.data.endTime};
    if(JSON.stringify(next)===availability.windowKey(sr))return res.status(400).json({message:'Choose a different date or time.'});
    sr.availabilityHistory=[...(sr.availabilityHistory||[]),{...previous,window:sr.availabilityWindow,changedAt:new Date()}];
    sr.order={...(sr.order||{}),event:{...(sr.order?.event||{}),...next}};
    sr.event={...(sr.event||{}),eventDate:next.date,startTime:next.startTime,endTime:next.endTime,timezone:next.timezone};
    sr.availabilityAcceptedAt=null;sr.availabilityUnavailableAt=null;sr.availabilityReason='';sr.availabilityWindow='';
    sr.status=STATUS.PENDING;sr.acceptedAt=null;sr.expiresAt=null;sr.reminderSentAt=null;sr.quoteRevision=(sr.quoteRevision||0)+1;
    sr.markModified?.('order');sr.markModified?.('event');
    try{await sr.save();}catch(error){if(error.name==='VersionError')return res.status(409).json({message:'The booking changed. Reload before trying again.'});throw error;}
    const notification=await sendRequested(sr).catch(()=>({sent:false}));
    return res.json({item:serialize(sr,false),notificationSent:Boolean(notification.sent)});
  });

  app.post('/api/service-requests/:id/decline', requireAuth, async (req,res) => {
    const sr = await find(req.params.id);
    if (!own(req,sr)) return notFound(res);
    if (!journey.describeRequest(sr).clientCancellable) return res.status(409).json({code:'WITHDRAWAL_NOT_ALLOWED',message:'This booking cannot be withdrawn after the deposit is sent or recorded. Contact the team for changes.'});
    { const d = journey.describeRequest(sr); sr.cancelledAtStage = (d.clientStatus === 'modified' ? d.previousClientStatus : d.clientStatus) || ''; } sr.cancelledAt = new Date(); // the step the booking was really at (a client edit is not a step of its own)
    sr.cancelledFromStatus = sr.status; sr.status = STATUS.CANCELLED; sr.declinedBy = 'client';
    try{await sr.save();}catch(error){if(error.name==='VersionError')return res.status(409).json({message:'The booking changed. Reload before continuing.'});throw error;}
    const mail = await notify(sr,'booking-withdrawn'); void notify(sr,'booking-withdrawn-admin');
    return res.json({item:serialize(sr,false),notificationSent:!!mail?.sent});
  });

  // The administrator revives a booking the client withdrew: it returns to the step it was withdrawn from.
  app.post('/api/service-requests/:id/revive', requireAdmin, async (req, res) => {
    const sr = await find(req.params.id);
    if (!sr) return notFound(res);
    const back = sr.cancelledFromStatus;
    if (sr.status !== STATUS.CANCELLED || sr.declinedBy !== 'client' || !back || !journey.rule(back).cancellable || journey.rule(back).isBooked || (sr.payments || []).some(p => !p.voided)) return res.status(409).json({ message: 'This booking cannot be revived.' });
    // The withdrawal stays in the booking's history (nothing is deleted): the Booking status shows it, then the revival.
    sr.withdrawalHistory = [...(sr.withdrawalHistory || []), { at: sr.cancelledAt, revivedAt: new Date(), from: back }];
    sr.status = back; sr.declinedBy = ''; sr.cancelledAt = null; sr.cancelledAtStage = ''; sr.cancelledFromStatus = '';
    try { await sr.save(); } catch (error) { if (error.name === 'VersionError') return res.status(409).json({ message: 'The booking changed. Reload before continuing.' }); throw error; }
    return res.json({ item: serialize(sr, true) });
  });
  // The client steps BACK through their own decisions (never the team's): undo the acceptance or the best-offer request (the quote awaits their decision again),
  // or restore a booking they cancelled to the status it had. Refused once money is recorded, once the quote lapsed, or when the date could have been taken (a confirmed booking).
  app.post('/api/service-requests/:id/client-step-back', requireAuth, async (req, res) => {
    const parsed = z.object({ to: z.enum(['quote', 'restore']), quoteRevision: z.number().int().nonnegative().optional() }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Choose a step to go back to.' });
    const sr = await find(req.params.id);
    if (!own(req, sr)) return notFound(res);
    // A withdrawn booking is a dead end for the client: only the administrator can revive it (POST /revive).
    if (parsed.data.to === 'restore') return res.status(403).json({ message: 'A withdrawn booking can only be revived by the administrator.' });
    const paid = (sr.payments || []).some(p => !p.voided);
    if (parsed.data.quoteRevision !== undefined && parsed.data.quoteRevision !== (sr.quoteRevision || 0)) return res.status(409).json({ message: 'The booking changed. Reload before continuing.' });
    if (parsed.data.to === 'quote') {
      if (![STATUS.ACCEPTED, STATUS.CHANGES_REQUESTED].includes(sr.status) || paid || sr.depositSentAt) return res.status(409).json({ message: 'This decision can no longer be undone.' });
      if (sr.expiresAt && sr.expiresAt <= new Date()) return res.status(409).json({ message: 'This quote has expired. Contact us to reactivate it.' });
      sr.status = STATUS.QUOTED; sr.acceptedAt = null; sr.depositSentAt = null; sr.changeRequest = ''; sr.changeRequestedAt = null;
      // A price offer the client sent with it goes too: the team has nothing left to review.
      if (sr.negotiation && !sr.negotiation.resolvedAt) { sr.negotiation = { ...sr.negotiation, resolvedAt: new Date(), withdrawn: true }; sr.negotiationHistory = (sr.negotiationHistory || []).map(entry => entry.revision === sr.negotiation.revision ? sr.negotiation : entry); }
    } else {
      const back = sr.cancelledFromStatus;
      if (sr.status !== STATUS.CANCELLED || sr.declinedBy !== 'client' || !back || !journey.rule(back).cancellable || journey.rule(back).isBooked || paid) return res.status(409).json({ message: 'This booking can no longer be restored. Contact us.' });
      sr.status = back; sr.declinedBy = ''; sr.cancelledAt = null; sr.cancelledAtStage = ''; sr.cancelledFromStatus = '';
    }
    try { await sr.save(); } catch (error) { if (error.name === 'VersionError') return res.status(409).json({ message: 'The booking changed. Reload before continuing.' }); throw error; }
    void notify(sr, 'booking-client-step-back-admin', { message: parsed.data.to === 'restore' ? 'The client restored a booking they had cancelled. It is back at the step it was at.' : 'The client undid their acceptance or change request. The quote is waiting for their decision again.' });
    return res.json({ item: serialize(sr, false) });
  });

  // A client report is not a payment: only the admin payment route records money.
  app.post('/api/service-requests/:id/deposit-sent', requireAuth, async (req, res) => {
    const parsed=z.object({quoteRevision:z.number().int().nonnegative(),confirmation:z.literal('DEPOSIT_SENT')}).strict().safeParse(req.body);
    if(!parsed.success)return res.status(400).json({message:'Confirm that you sent the deposit for this quote.'});
    const sr=await find(req.params.id);
    if(!own(req,sr))return notFound(res);
    if(parsed.data.quoteRevision!==(sr.quoteRevision||0))return res.status(409).json({message:'The quote changed. Review it before reporting a deposit.'});
    if(sr.status!==STATUS.ACCEPTED||isExpired(sr)||!(quoteTotals(sr).deposit>0)||(sr.payments||[]).some(p=>!p.voided&&(p.amountCents||0)>0))return res.status(409).json({message:'A deposit can only be reported for an accepted quote awaiting payment.'});
    if(sr.depositSentAt)return res.json({item:serialize(sr,false)});
    sr.depositSentAt=new Date();
    try{await sr.save();}catch(error){if(error.name==='VersionError')return res.status(409).json({message:'The booking changed. Reload before continuing.'});throw error;}
    void notify(sr,'booking-deposit-sent-admin');
    return res.json({item:serialize(sr,false)});
  });

  app.post('/api/service-requests/:id/accept', requireAuth, async (req, res) => {
    const sr = await find(req.params.id);
    if (!own(req, sr)) return notFound(res);
    if (isExpired(sr)) {
      sr.status = STATUS.EXPIRED;
      try{await sr.save();}catch(error){if(error.name==='VersionError')return res.status(409).json({message:'The booking changed. Reload before continuing.'});throw error;}
    }
    if (!journey.rule(sr.status).awaitingClient) return res.status(409).json({ message: `This quote is ${sr.status.replace('_', ' ')} and cannot be accepted.` });
    if(req.body?.quoteRevision!==undefined && req.body.quoteRevision!==(sr.quoteRevision||0))return res.status(409).json({message:'The quote changed. Review the latest prices before accepting.'});
    sr.status = STATUS.ACCEPTED;
    sr.acceptedAt = new Date();
    if(sr.quotedAt){
      const history=[...(sr.quoteHistory||[])],index=history.findIndex(quote=>+new Date(quote.at)===+new Date(sr.quotedAt));
      const entry={...(index>=0?(history[index].toObject?history[index].toObject():history[index]):{at:sr.quotedAt,quoteRevision:sr.quoteRevision||0}),acceptedAt:sr.acceptedAt};
      if(index>=0)history[index]=entry;else history.push(entry);
      sr.quoteHistory=history;
    }
    try{await sr.save();}catch(error){if(error.name==='VersionError')return res.status(409).json({message:'The booking changed. Reload before continuing.'});throw error;}
    void notify(sr,'booking-quote-accepted'); void notify(sr,'booking-accepted-admin');
    return res.json({ item: serialize(sr, false) });
  });

  app.post('/api/service-requests/:id/request-changes', requireAuth, async (req, res) => {
    const parsed = z.object({ message: z.string().trim().min(1).max(2000) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Describe the changes you need.' });
    const sr = await find(req.params.id);
    if (!own(req, sr)) return notFound(res);
    if (isExpired(sr) || !journey.rule(sr.status).awaitingClient) return res.status(409).json({ message: 'Only an active quote can be changed.' });
    sr.status = STATUS.CHANGES_REQUESTED;
    sr.changeRequest = parsed.data.message; sr.changeRequestedAt = new Date();
    try{await sr.save();}catch(error){if(error.name==='VersionError')return res.status(409).json({message:'The booking changed. Reload before continuing.'});throw error;}
    void notify(sr,'booking-changes-requested',{message:sr.changeRequest}); void notify(sr,'booking-changes-requested-admin',{message:sr.changeRequest});
    return res.json({ item: serialize(sr, false) });
  });

  // Extend an active quote, or reactivate an expired one: new expiry = from now (expired) or from current expiry (active).
  app.post('/api/service-requests/:id/extend', requireAdmin, async (req, res) => {
    const parsed = z.object({ days: z.coerce.number().int().min(1).max(60).default(7) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Days must be between 1 and 60.' });
    const sr = await find(req.params.id);
    if (!sr) return notFound(res);
    if (!journey.rule(sr.status).extendable || !sr.quotedAt) {
      return res.status(409).json({ message: 'Only a sent quote can be extended or reactivated.' });
    }
    try{require('./booking-availability').requireAvailability(sr);}catch(error){return res.status(error.status).json({message:error.message,code:error.code});}
    if(sr.negotiation && !sr.negotiation.resolvedAt)return res.status(409).json({message:'Review the client offer and publish a revised quote before extending.'});
    const base = journey.rule(sr.status).expires && sr.expiresAt > new Date() ? sr.expiresAt.getTime() : Date.now();
    sr.expiresAt = new Date(base + parsed.data.days * DAY_MS);
    sr.status = STATUS.QUOTED;
    sr.quoteRevision=(sr.quoteRevision||0)+1;
    sr.reminderSentAt = null;
    try{await sr.save();}catch(error){if(error.name==='VersionError')return res.status(409).json({message:'The booking changed. Reload before continuing.'});throw error;}
    void notify(sr,'booking-quote-extended');
    return res.json({ item: serialize(sr, true) });
  });

  app.post('/api/service-requests/:id/cancel', requireAdmin, async (req, res) => {
    const sr = await find(req.params.id);
    if (!sr) return notFound(res);
    { const d = journey.describeRequest(sr); sr.cancelledAtStage = (d.clientStatus === 'modified' ? d.previousClientStatus : d.clientStatus) || ''; } sr.cancelledAt = new Date(); // the step the booking was really at (a client edit is not a step of its own)
    sr.status = STATUS.CANCELLED;
    try{await sr.save();}catch(error){if(error.name==='VersionError')return res.status(409).json({message:'The booking changed. Reload before continuing.'});throw error;}
    void notify(sr,'booking-cancelled');
    return res.json({ item: serialize(sr, true) });
  });

  app.post('/api/service-requests/:id/delete', requireAdmin, async (req, res) => {
    if (req.body?.confirmation !== 'DELETE') return res.status(400).json({ message: 'Confirm that you want to permanently delete this booking.' });
    const sr = await find(req.params.id);
    if (!sr) return notFound(res);
    try {
      const { EventBooking } = require('./payments'), { Meeting } = require('./meetings'), permanent = require('./permanent-deletion');
      const {StoredFile}=require('./mobile-admin');
      const result = await deleteBooking(sr, { EventBooking, Meeting, StoredFile, removeOwnedData:require('./booking-owned-data').removeBookingOwnedData, removeFile:filter=>permanent.remove(StoredFile,filter), remove: (filter) => permanent.remove(Model, filter) }, { includePayments: req.body?.includePayments === true });
      console.info('Booking deleted by an administrator:', sr.externalId);
      return res.json(result);
    } catch (error) {
      if (error.status === 409) return res.status(409).json({ message: error.message, ...(error.code ? { code: error.code } : {}) });
      throw error;
    }
  });

  if (require.main?.filename?.endsWith('server.js')) {
    setInterval(() => sweepQuotes().catch((e) => console.error('Quote sweep failed:', e)), SWEEP_MS).unref();
  }
}

module.exports = { DAY_MS, quoteTotals, registerQuoteLifecycle, sweepQuotes, isExpired, deleteBooking };
