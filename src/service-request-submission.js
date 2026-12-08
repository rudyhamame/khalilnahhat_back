const { z } = require('zod');
const { eventSchema, normalizeQuoteItems } = require('./quote-validation');
const eventOrder = require('./event-order');
const { STATUS } = require('./booking-journey');
const {createBookingCode,bookingCodeCollision}=require('./booking-code');
const { evaluateSubmissionReplay, fingerprintSubmission, isSubmissionDuplicateKey } = require('./service-request-idempotency');

const serviceRequestCreateSchema = z.object({
  clientSubmissionId: z.string().uuid().optional(),
  draftId: z.string().uuid().optional(),
  conversationMessageIds:z.array(z.uuid()).max(1000).optional(),
  items: z.array(z.object({
    serviceId: z.string().trim().min(1),
    name: z.string().trim().min(1),
    category: z.string().trim().min(1),
    quantity: z.coerce.number().int().min(1),
  })).min(1, 'Select at least one service.'),
  event: eventSchema.optional(),
  order: eventOrder.orderSchema.optional(),
  voucherCode: z.string().trim().max(40).optional(),
});

function registerServiceRequestSubmission(app, { requireAuth, ServiceRequest, Equipment, vouchers, serializeServiceRequest, sendServiceRequestNotification, sendBookingRequested=require('./booking-process-mail').sendBookingRequested, createConfirmationCode=createBookingCode, loadServiceCatalog=()=>require('./setup-catalog').list(), loadConversation=(owner,id)=>require('./booking-conversations').mongoStore.get(owner,id) }) {
  app.post('/api/service-requests', requireAuth, async (request, response) => {
    const parsed = serviceRequestCreateSchema.safeParse(request.body);

    if (!parsed.success) {
      return response.status(400).json({
        message: 'Service request payload failed validation.',
        errors: parsed.error.flatten().fieldErrors,
      });
    }

    if(parsed.data.conversationMessageIds?.length&&!parsed.data.draftId)return response.status(400).json({message:'A conversation must belong to a booking draft.'});
    const user = request.authUser;
    const draftVoucher=parsed.data.order?.additional?.voucherCode?.trim().toUpperCase();
    if(draftVoucher&&parsed.data.voucherCode&&draftVoucher!==parsed.data.voucherCode.trim().toUpperCase())return response.status(400).json({message:'The voucher changed. Review the current draft code before submitting.'});
    if(draftVoucher&&!parsed.data.voucherCode)parsed.data.voucherCode=draftVoucher;
    if(!require('./booking-file-links').ownsBookingFiles(parsed.data.order,request.authUser))return response.status(403).json({message:'These files do not belong to your account.'});
    const submissionPayload = { items: parsed.data.items, event: parsed.data.event || null, order: parsed.data.order || null, voucherCode: parsed.data.voucherCode || '', ...(parsed.data.draftId?{draftId:parsed.data.draftId}:{}),...(parsed.data.conversationMessageIds?{conversationMessageIds:parsed.data.conversationMessageIds}:{}) };
    const submissionHash = parsed.data.clientSubmissionId ? fingerprintSubmission(submissionPayload) : undefined;
    const findExistingSubmission = async () => ServiceRequest.findOne({ userId: user._id, clientSubmissionId: parsed.data.clientSubmissionId }).select('+submissionHash');
    const sendReplay = async (existing) => {
      const replay = evaluateSubmissionReplay(existing, submissionHash);
      if (replay.kind === 'conflict') return response.status(409).json({ message: 'This submission ID was already used for different booking details. Review the request and submit the updated details again.' });
      return response.status(200).json({ item: serializeServiceRequest(existing, false), notificationSent: false, replayed: true });
    };
    // Both the public confirmation code and submission-retry identity are indexed before writing.
    await ServiceRequest.init();
    if (parsed.data.clientSubmissionId) {
      // Wait for the compound unique index before accepting protected submissions.
      const existing = await findExistingSubmission();
      if (existing) return sendReplay(existing);
    }
    let serviceCatalog=[];
    const selectedServices=eventOrder.selectedServiceOfferings(parsed.data.order);
    if(parsed.data.order){
      try{serviceCatalog=await loadServiceCatalog();const live=serviceCatalog.filter(row=>row.kind==='service'&&row.serviceType==='offering'&&row.isActive!==false&&!['dj','mc','rental'].includes(row.id));
        eventOrder.registerServiceChoiceFields(live);
        if(selectedServices.some(id=>!live.some(row=>row.id===id)))return response.status(400).json({message:'A selected service is no longer published. Review your service selections before submitting.'});
      }catch{return response.status(503).json({message:'Services are temporarily unavailable. Please retry.'});}
    }
    if (parsed.data.order) {
      try { const known=new Set(parsed.data.items.map(item=>item.serviceId));parsed.data.items.push(...require('./service-offerings').serviceQuoteLines(parsed.data.order,serviceCatalog).filter(item=>!['svc-dj','svc-mc','svc-rental'].includes(item.serviceId)&&!known.has(item.serviceId)));Object.assign(parsed.data,eventOrder.prepareSubmittedOrder(parsed.data.order,request.authUser,parsed.data.items,await Equipment.find({isActive:true}),serviceCatalog)); }
      catch(error){return response.status(400).json({message:error.message,fields:error.fields});}
    } else if(parsed.data.event){
      try {parsed.data.items=normalizeQuoteItems(parsed.data.items,await Equipment.find({isActive:true}));}
      catch(error){return response.status(400).json({message:error.message});}
    }

    // Snapshot only this authenticated owner's draft conversation. Never accept
    // transcript text supplied in the submission body or load another owner.
    let conversation=null;
    if(parsed.data.draftId&&parsed.data.conversationMessageIds?.length){
      try{
        const saved=await loadConversation(String(user._id||user.id),parsed.data.draftId);
        const savedIds=new Set((saved?.messages||[]).map(message=>message.id));
        if(parsed.data.conversationMessageIds?.some(id=>!savedIds.has(id)))return response.status(409).json({message:'Your conversation has not finished saving. Retry saving it before submitting the booking.'});
        conversation={draftId:parsed.data.draftId,messages:(saved?.messages||[]).map(({id,role,content,mode,segmentId,fieldPath,section,face,createdAt})=>({id,role,content,mode,segmentId,fieldPath,section,face,createdAt}))};
      }catch{return response.status(503).json({message:'The draft conversation could not be attached. Please retry; nothing was submitted.'});}
    }

    // A voucher is claimed before the booking is saved and released again if saving fails.
    let voucher = null;
    if (parsed.data.voucherCode) {
      const claimed = await vouchers.reserve(parsed.data.voucherCode, user);
      if (claimed.error) return response.status(400).json({ message: claimed.error });
      voucher = claimed.voucher;
    }
    let serviceRequest;
    try {
     for(let attempt=0;attempt<4;attempt++){
      const confirmationCode=createConfirmationCode();
      try{serviceRequest = await ServiceRequest.create({
      externalId: `service-request-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      userId: user._id,
      customerName: `${user.firstName} ${user.lastName}`.trim(),
      customerUsername: user.username,
      customerEmail: user.email,
      items: parsed.data.items,
      event: parsed.data.event || null,
      order: parsed.data.order || null,
      conversation,
      requestNumber: confirmationCode,
      confirmationCode,
      status: STATUS.PENDING,
      voucher: voucher ? vouchers.snapshot(voucher) : null,
      ...(parsed.data.clientSubmissionId ? { clientSubmissionId: parsed.data.clientSubmissionId, submissionHash } : {}),
      });break;}catch(error){if(!bookingCodeCollision(error)||attempt===3)throw error;}
     }
    } catch (error) {
      if (voucher) await vouchers.release(voucher).catch(() => {});
      if (parsed.data.clientSubmissionId && isSubmissionDuplicateKey(error)) {
        const existing = await findExistingSubmission();
        if (existing) return sendReplay(existing);
      }
      throw error;
    }
    require('./admin-alerts').alert('booking');
    if (voucher) await vouchers.record(voucher, user, serviceRequest).catch((error) => console.error('Voucher redemption record failed:', error));

    let notificationSent = false,customerNotificationSent=false;

    try {
      const notification = await sendServiceRequestNotification(serviceRequest);
      notificationSent = notification.sent;
    } catch (error) {
      console.error('Failed to send Brevo service request notification:', error);
    }

    try{customerNotificationSent=Boolean((await sendBookingRequested(serviceRequest)).sent);}catch(error){console.error('Booking receipt email failed:',error.name);}

    return response.status(201).json({
      item: serializeServiceRequest(serviceRequest, false),
      notificationSent,customerNotificationSent,
    });
  });

}
module.exports = { registerServiceRequestSubmission };
