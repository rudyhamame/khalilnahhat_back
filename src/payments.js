const {paymentReceiptHtml}=require('./payment-receipt');
const {equipmentDemand}=require('./equipment-demand');
const mongoose = require('mongoose');
const { z } = require('zod');
const { ServiceRequest } = require('./models');
const journey = require('./booking-journey');
const { Equipment } = require('./equipment');
const { sendBookingConfirmation } = require('./brevo');
const { quoteTotals, isExpired } = require('./quote-lifecycle');

const bookingSchema = new mongoose.Schema(
  {
    requestId: { type: String, required: true, unique: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    eventDate: { type: String, required: true },
    equipment: [{ _id: false, slug: String, quantity: Number }],
    paidAt: { type: Date, default: null },
  },
  { timestamps: true },
);
// One event per date: a single DJ team. ponytail: per-crew capacity if a second team is added.
bookingSchema.index({ eventDate: 1 }, { unique: true });
const EventBooking = mongoose.models.EventBooking || mongoose.model('EventBooking', bookingSchema);

// Cash is deliberately not accepted. Payments are recorded by the admin after they arrive.
const METHODS = ['etransfer', 'cheque', 'bank_transfer', 'other'];
const toCents = (dollars) => Math.round(Number(dollars || 0) * 100);
const livePayments = (sr) => (sr.payments || []).filter((p) => !p.voided);
const netPaidCents = (sr) => livePayments(sr).reduce((s, p) => s + p.amountCents, 0);

const recordSchema = z.object({
  kind: z.enum(['deposit', 'balance', 'refund']),
  amount: z.coerce.number().positive().max(1e6),
  method: z.enum(METHODS),
  reference: z.string().trim().max(200).default(''),
  receivedAt: z.coerce.date().optional(),
});

// Equipment with stockTracked must fit alongside every other booking on that date.
async function stockProblem(sr, EquipmentModel = Equipment, BookingModel = EventBooking) {
  const wanted = sr.items.filter((i) => !i.serviceId.startsWith('svc-'));
  if (!wanted.length) return '';
  const catalog = await EquipmentModel.find({});
  let demand;
  try{demand=equipmentDemand(wanted,catalog);}catch(error){return error.message;}
  const tracked=catalog.filter(row=>row.stockTracked!==false&&Number.isSafeInteger(row.quantityOwned));
  const others = await BookingModel.find({ eventDate: sr.event.eventDate, requestId: { $ne: sr.externalId } });
  for (const eq of tracked) {
    const requested=demand.find(row=>row.slug===eq.slug)?.quantity||0;
    if(!requested)continue;
    const used = others.flatMap((b) => b.equipment).filter((e) => e.slug === eq.slug).reduce((s, e) => s + e.quantity, 0);
    if (used + requested > eq.quantityOwned) return `${eq.name} is not available in the requested quantity on that date.`;
  }
  return '';
}

const money = (cents) => new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' }).format(Number(cents || 0) / 100);
function registerPayments(app, { requireAuth, requireAdmin, serialize, Model = ServiceRequest, BookingModel = EventBooking, EquipmentModel = Equipment, sendConfirmation = sendBookingConfirmation, notify = require('./booking-events-mail').notifyBooking }) {
  const find = (id) => Model.findOne({ externalId: id });
  const fail = (res, code, message) => res.status(code).json({ message });

  app.post('/api/service-requests/:id/payments', requireAdmin, async (req, res) => {
    const parsed = recordSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, 'Enter an amount and a payment method (e-transfer, cheque, bank transfer or other).');
    const { kind, amount, method, reference, receivedAt } = parsed.data;
    const sr = await find(req.params.id);
    if (!sr) return fail(res, 404, 'Service request not found.');
    const cents = toCents(amount);
    const net = netPaidCents(sr);
    const totalCents = toCents(quoteTotals(sr).total);

    if (kind === 'deposit' && isExpired(sr)) return fail(res, 409, 'This quote has expired. Extend and accept it again before recording a deposit.');
    if (kind !== 'refund' && net + cents > totalCents) return fail(res, 400, 'That is more than the remaining balance.');
    if (kind === 'deposit' && !journey.rule(sr.status).canRecordDeposit) return fail(res, 409, 'A deposit can be recorded once the customer has accepted the quote.');
    if (kind !== 'deposit' && !journey.rule(sr.status).isBooked) return fail(res, 409, 'Confirm the booking with a deposit first.');
    if (kind === 'balance' && net + cents > totalCents) return fail(res, 400, 'That is more than the remaining balance.');
    if (kind === 'refund' && cents > net) return fail(res, 400, 'Refund is larger than the amount received.');

    let booking = null;
    if (kind === 'deposit' && net + cents >= toCents(sr.depositAmount)) {
      if (!sr.event?.eventDate) return fail(res, 400, 'This request has no event date.');
      const problem = await stockProblem(sr, EquipmentModel, BookingModel);
      if (problem) return fail(res, 409, problem);
      try {
        booking = await BookingModel.create({
          requestId: sr.externalId, userId: sr.userId, eventDate: sr.event.eventDate, paidAt: receivedAt || new Date(),
          equipment: equipmentDemand(sr.items,await EquipmentModel.find({})),
        });
      } catch (e) {
        if (e.code === 11000) return fail(res, 409, 'That date is already booked by another confirmed event.');
        throw e;
      }
    }

    sr.payments.push({ kind, amountCents: kind === 'refund' ? -cents : cents, method, reference, paidAt: receivedAt || new Date() });
    if (booking) { sr.status = journey.STATUS.CONFIRMED; sr.confirmedAt = new Date(); }
    try {
      await sr.save();
    } catch (e) {
      if (booking) await BookingModel.deleteOne({ _id: booking._id });
      if(e.name==='VersionError')return fail(res,409,'The booking changed while recording this payment. Reload and check the recorded payments before trying again.');
      throw e;
    }
    if (booking) sendConfirmation(sr, cents).catch((e) => console.error('Booking confirmation email failed:', e));
    if (kind !== 'refund') {
      const payment=sr.payments.at(-1),balanceCents=Math.max(0,totalCents-netPaidCents(sr));
      const details={
        receiptId:String(payment._id||payment.id),paymentAmount:money(cents),
        paymentDate:new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',dateStyle:'long',timeStyle:'short'}).format(new Date(payment.paidAt)),
        paymentMethod:({etransfer:'E-transfer',cheque:'Cheque',bank_transfer:'Bank transfer',other:'Other'})[method],
        paymentReference:reference||'Not provided',total:money(totalCents),totalPaid:money(netPaidCents(sr)),balance:money(balanceCents),
        paymentStatus:balanceCents===0?'Paid in full. No further payment is due.':booking?'Your booking is confirmed. Your remaining balance is shown above.':'Your payment has been recorded. A balance remains due.',
      };
      try{await notify(sr,kind==='deposit'?'booking-deposit-receipt':'booking-balance-receipt',details);}
      catch(error){console.error('Payment receipt email failed:',error.name);}
    }
    return res.status(201).json({ item: serialize(sr, true) });
  });

  // Entries are never deleted, only voided, so the history stays auditable.
  app.post('/api/service-requests/:id/payments/:paymentId/void', requireAdmin, async (req, res) => {
    const sr = await find(req.params.id);
    const p = sr?.payments.id(req.params.paymentId);
    if (!p || p.voided) return fail(res, 404, 'Payment not found.');
    p.voided = true;
    await sr.save();
    void notify(sr, 'booking-payment-voided', { paymentAmount: money(Math.abs(p.amountCents)), balance: money(toCents(quoteTotals(sr).total) - netPaidCents(sr)) });
    return res.json({ item: serialize(sr, true) });
  });

  // Printable receipt for one payment; the owner or an admin.
  app.get('/api/service-requests/:id/receipt/:paymentId', requireAuth, async (req, res) => {
    const sr = await find(req.params.id);
    const u = req.authUser;
    const p = sr && (String(sr.userId) === String(u._id) || u.isAdmin) ? sr.payments.id(req.params.paymentId) : null;
    if (!p || p.voided) return fail(res, 404, 'Receipt not found.');
    res.set('Cache-Control','private, no-store');
    return res.type('html').send(paymentReceiptHtml(sr,p));
  });

  app.get('/api/bookings/confirmed', requireAdmin, async (_req, res) => {
    const items = await BookingModel.find().sort({ eventDate: 1 });
    const reqs = await Model.find({ externalId: { $in: items.map((b) => b.requestId) } });
    const byId = new Map(reqs.map((r) => [r.externalId, r]));
    res.json({ items: items.map((b) => ({ eventDate: b.eventDate, requestId: b.requestId, customerName: byId.get(b.requestId)?.customerName || '',
      venue: byId.get(b.requestId)?.event?.venueName || '', equipment: b.equipment, paidAt: b.paidAt })) });
  });

  // Admin payment ledger across all requests, newest first.
  app.get('/api/transactions', requireAdmin, async (_req, res) => {
    const reqs = await Model.find({ 'payments.0': { $exists: true } });
    const items = reqs.flatMap((sr) => sr.payments.map((p) => ({
      id: String(p._id), type: p.method, status: p.voided ? 'void' : 'recorded', paymentStatus: p.voided ? 'void' : p.kind === 'refund' ? 'refunded' : 'paid',
      amountTotal: p.amountCents, currency: 'CAD', customerEmail: sr.customerEmail, requestGroupId: sr.externalId, serviceId: p.kind,
      serviceName: `${sr.requestNumber || sr.externalId} · ${p.kind}${p.reference ? ` · ${p.reference}` : ''}`, requestCount: 0, requestTitles: [], confirmationCodes: [],
      createdAt: p.paidAt, receiptSent: false, paymentIntentId: '',
    })));
    res.json({ items: items.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)) });
  });
}

module.exports = { EventBooking, registerPayments };
