// POST /api/admin-ship — you (or your supplier) add the tracking number once the kit ships.
// Header:  Authorization: Bearer <ADMIN_TOKEN>
// Body:    { "order": "pay_XXXX", "trackingNumber": "AB123456789GB", "carrier": "Royal Mail" }
import { getOrder, saveOrder } from '../lib/store.js';
import { sendEmail, shippedEmail } from '../lib/email.js';
import { sendConfirmation, sendDelivered } from '../lib/order-email.js';
import { registerTracking, trackingNumber as normaliseTracking } from '../lib/tracking.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!process.env.ADMIN_TOKEN || token !== process.env.ADMIN_TOKEN) return res.status(401).json({ error: 'Unauthorized' });

  const { order, trackingNumber, carrier, status, force } = req.body || {};
  if (!order) return res.status(400).json({ error: 'order is required' });
  const before = await getOrder(order);
  if (!before) return res.status(404).json({ error: 'Order not found' });

  if (force === true) {
    if (!await sendConfirmation(before.order, { force: true }).catch(() => false))
      return res.status(502).json({ error: 'Confirmation email not sent' });
    return res.status(200).json({ ...(await getOrder(before.order)), confirmationResent: true });
  }

  const number = normaliseTracking(trackingNumber);
  if (trackingNumber && !number) return res.status(400).json({ error: 'Invalid tracking number' });
  const changed = number && number !== before.trackingNumber;
  let saved = await saveOrder(order, {
    ...(changed && { trackingNumber: number, status: 'shipped', shippedAt: new Date().toISOString() }),
    ...(carrier && { carrier }),
    ...(status && { status }),
  });
  let trackingRegistered = Boolean(number && saved.track123RegisteredNumber === number);
  if (number && !trackingRegistered) {
    trackingRegistered = await registerTracking(number).catch(() => false);
    if (trackingRegistered) saved = await saveOrder(order, { track123RegisteredNumber: number });
  }
  let emailed = false;
  const previouslySent = before.shippedEmailTrackingNumber ||
    (before.shippedEmailAt ? before.trackingNumber : null);
  if (number && saved.email && number !== previouslySent) {
    emailed = await sendEmail({
      to: saved.email,
      ...shippedEmail(saved),
      idempotencyKey: 'calmo-shipped/' + saved.order + '/' + number,
    }).catch(() => false);
    if (emailed) saved = await saveOrder(order, { shippedEmailAt: new Date().toISOString(), shippedEmailTrackingNumber: number });
  }
  if (status === 'delivered' && saved.trackingNumber) {
    await sendDelivered(saved.order).catch(() => false);
    saved = await getOrder(saved.order);
  }
  return res.status(200).json({ ...saved, emailed, trackingRegistered });
}
