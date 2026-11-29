const permanentDeletion=require('./permanent-deletion');
const {sessionKey:liveBroadcastSession,requestScope,memberName}=require('./live-interactions');
// Manual dashboard and Echo AI Administrator dispatch through these same handlers.
function registerLiveRequestRoutes(app,{
 requireAuth,requireAdmin,getLiveStreamConfig,LiveRequest,
 liveRequestAnalysisSchema,liveRequestCheckoutSchema,liveRequestReviewSchema,
 analyzeLiveRequest,buildDirectRequestMetadata,createCode,
 serializeLiveRequest,
}) {
app.post('/api/live-requests/analyze', requireAuth, async (request, response) => {
  const parsed = liveRequestAnalysisSchema.safeParse(request.body);

  if (!parsed.success) {
    return response.status(400).json({
      message: 'Live request analysis payload failed validation.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }

  const analysis = await analyzeLiveRequest(parsed.data.message, {
    requesterName: parsed.data.requesterName,
  });

  if (!analysis.metadata.track) {
    return response.status(400).json({
      message: 'The request agent could not recognize a song title yet.',
    });
  }

  return response.json({
    analysis: {
      metadata: analysis.metadata,
      aiSummary: analysis.summary,
    },
  });
});

// Song requests are free; every request waits for Khalil's review before it is used.
async function createLiveRequest(request, response) {
  const session = liveBroadcastSession(await getLiveStreamConfig());
  if (!session || request.body?.session !== session) return response.status(409).json({ message: 'Refresh to request a song for the current live broadcast.' });
  const parsed = liveRequestCheckoutSchema.safeParse(request.body);

  if (!parsed.success) {
    return response.status(400).json({
      message: 'Live request payload failed validation.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }

  if (!require('./live-rate-limit').consumeLiveQuota(request.authUser._id,parsed.data.requests.length)) return response.status(429).set('Retry-After','60').json({message:'Please wait a minute before sending more song requests.'});
  const requestGroupId = createCode('GROUP');
  await LiveRequest.insertMany(parsed.data.requests.map((item) => ({
    externalId: `live-request-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    requesterName: memberName(request.authUser),
    requesterEmail: request.authUser.email,
    requesterUserId: String(request.authUser._id),
    broadcastSessionId: session,
    requestGroupId,
    confirmationCode: createCode('REQ'),
    message: item.message,
    ...buildDirectRequestMetadata(item.message),
    requestStatus: 'pending_admin',
    paymentStatus: 'none',
    aiSummary: 'Awaiting Khalil review.',
  })));

  return response.status(201).json({ message: 'Request sent. Khalil will review it.' });
}

app.post('/api/live-requests/checkout', requireAuth, createLiveRequest);
app.post('/api/live-requests', requireAuth, createLiveRequest);

app.get('/api/live-requests/admin', requireAdmin, async (request, response) => {
  const session = request.query.broadcast === 'current' ? liveBroadcastSession(await getLiveStreamConfig()) : undefined;
  if (session === null) return response.json({ session: null, items: [] });
  const requests = await LiveRequest.find({ paymentStatus: { $in: ['paid', 'none'] }, ...(session ? requestScope(session) : {}) }).sort({ createdAt: -1 }).limit(200);
  response.set('Cache-Control', 'no-store');

  return response.json({
    session, items: requests.map(serializeLiveRequest),
  });
});

app.delete('/api/live-requests/:id', requireAdmin, async (request, response) => {
  const deleted = await permanentDeletion.remove(LiveRequest,{externalId:request.params.id});

  if (!deleted) {
    return response.status(404).json({
      message: 'Live request not found.',
    });
  }

  return response.json({
    id: deleted.externalId,
    message: 'Audience request deleted.',
  });
});

app.post('/api/live-requests/:id/recover', requireAdmin, async(request,response)=>{
 const session=liveBroadcastSession(await getLiveStreamConfig());
 if(!session||request.body?.session!==session)return response.status(409).json({message:'The live stream changed. Refresh its requests.'});
 const item=await LiveRequest.findOne({externalId:request.params.id,...requestScope(session)});
 if(!item)return response.status(404).json({message:'Request not found in this broadcast.'});
 if(item.requestStatus!=='reviewing'||Date.now()-new Date(item.updatedAt).getTime()<120000)return response.status(409).json({message:'This review is still running. Wait two minutes before recovering it.'});
 const recovered=await LiveRequest.findOneAndUpdate({_id:item._id,requestStatus:'reviewing',updatedAt:item.updatedAt},{$set:{requestStatus:'pending_admin'}},{new:true});
 if(!recovered)return response.status(409).json({message:'The review changed. Refresh its status.'});
 return response.json({item:serializeLiveRequest(recovered)});
});

app.patch('/api/live-requests/:id/review', requireAdmin, async (request, response) => {
  const parsed = liveRequestReviewSchema.safeParse(request.body);

  if (!parsed.success) {
    return response.status(400).json({
      message: 'Live request review payload failed validation.',
      errors: parsed.error.flatten().fieldErrors,
    });
  }

  const liveRequest = await LiveRequest.findOne({ externalId: request.params.id });

  if (!liveRequest) {
    return response.status(404).json({
      message: 'Live request not found.',
    });
  }

  const session = liveBroadcastSession(await getLiveStreamConfig());
  if (!session || parsed.data.session !== session || (liveRequest.broadcastSessionId || liveRequest.broadcastRoomName) !== session) return response.status(409).json({message:'The live stream changed. Refresh before reviewing requests.'});
  if (liveRequest.requestStatus !== 'pending_admin') return response.status(409).json({message:'This request has already been reviewed.',item:serializeLiveRequest(liveRequest)});
  if (parsed.data.decision === 'rejected') {
    const rejected = await LiveRequest.findOneAndUpdate({_id:liveRequest._id,requestStatus:'pending_admin'},{$set:{requestStatus:'rejected',adminNote:parsed.data.adminNote}},{new:true});
    if (!rejected) return response.status(409).json({message:'This request was already reviewed.'});
    liveRequest.requestStatus = rejected.requestStatus;
    liveRequest.adminNote = rejected.adminNote;

    return response.json({
      item: serializeLiveRequest(liveRequest),
    });
  }

  const approved = await LiveRequest.findOneAndUpdate(
    {_id:liveRequest._id,requestStatus:'pending_admin'},
    {$set:{requestStatus:'approved',adminNote:parsed.data.adminNote}},
    {new:true},
  );
  if(!approved)return response.status(409).json({message:'This request was already reviewed.'});
  return response.json({item:serializeLiveRequest(approved)});
});

}
module.exports={registerLiveRequestRoutes};
