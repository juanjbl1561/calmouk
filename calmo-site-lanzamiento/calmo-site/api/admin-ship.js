// POST /api/admin-ship — you (or your supplier) add the tracking number once the kit ships.
// Header:  Authorization: Bearer <ADMIN_TOKEN>
// Body:    { "order": "pay_XXXX", "trackingNumber": "AB123456789GB", "carrier": "Royal Mail" }
import { getOrder, saveOrder, listOrders } from '../lib/store.js';
import { sendConfirmation, sendDelivered, sendDispatch } from '../lib/order-email.js';
import { registerTracking, trackingNumber as normaliseTracking } from '../lib/tracking.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!process.env.ADMIN_TOKEN || token !== process.env.ADMIN_TOKEN) return res.status(401).json({ error: 'Unauthorized' });

  const { order, trackingNumber, carrier, status, force, action, supplierOrder } = req.body || {};
  res.setHeader('Cache-Control', 'private, no-store');
  if (action === 'list') {
    const offset = Math.max(0, Math.min(100000, parseInt(req.body.offset, 10) || 0));
    return res.status(200).json(await listOrders({ offset, withoutTracking: req.body.withoutTracking === true }));
  }
  if (typeof order !== 'string' || !order.trim()) return res.status(400).json({ error: 'order is required' });
  const before = await getOrder(order);
  if (!before) return res.status(404).json({ error: 'Order not found' });

  if (force === true) {
    if (!await sendConfirmation(before.order, { force: true }).catch(() => false))
      return res.status(502).json({ error: 'Confirmation email not sent' });
    return res.status(200).json({ ...(await getOrder(before.order)), confirmationResent: true });
  }

  if (action === 'lookup' || (trackingNumber === undefined && supplierOrder === undefined && !carrier && !status)) {
    return res.status(200).json(before);
  }
  if (supplierOrder !== undefined && (typeof supplierOrder !== 'string' || supplierOrder.length > 500)) {
    return res.status(400).json({ error: 'Supplier order must be 500 characters or fewer' });
  }
  const number = normaliseTracking(trackingNumber);
  if (trackingNumber && !number) return res.status(400).json({ error: 'Invalid tracking number' });
  const changed = number && number !== before.trackingNumber;
  let saved = await saveOrder(order, {
    ...(changed && { trackingNumber: number, status: 'shipped', shippedAt: new Date().toISOString() }),
    ...(carrier && { carrier }),
    ...(supplierOrder !== undefined && { supplierOrder: supplierOrder.trim() }),
    ...(status && { status }),
  });
  let trackingRegistered = Boolean(number && saved.track123RegisteredNumber === number);
  if (number && !trackingRegistered) {
    trackingRegistered = await registerTracking(number).catch(() => false);
    if (trackingRegistered) saved = await saveOrder(order, { track123RegisteredNumber: number });
  }
  const emailed = number ? await sendDispatch(saved.order, number).catch(() => false) : false;
  if (emailed) saved = await getOrder(saved.order);
  if (status === 'delivered' && saved.trackingNumber) {
    await sendDelivered(saved.order).catch(() => false);
    saved = await getOrder(saved.order);
  }
  return res.status(200).json({ ...saved, emailed, trackingRegistered });
}
