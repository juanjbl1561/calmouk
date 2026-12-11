// POST /api/admin-ship — you (or your supplier) add the tracking number once the kit ships.
// Header:  Authorization: Bearer <ADMIN_TOKEN>
// Body:    { "order": "pay_XXXX", "trackingNumber": "AB123456789GB", "carrier": "Royal Mail" }
import { getOrder, saveOrder } from '../lib/store.js';
import { sendEmail, shippedEmail } from '../lib/email.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!process.env.ADMIN_TOKEN || token !== process.env.ADMIN_TOKEN) return res.status(401).json({ error: 'Unauthorized' });

  const { order, trackingNumber, carrier, status } = req.body || {};
  if (!order) return res.status(400).json({ error: 'order is required' });
  const before = await getOrder(order);
  if (!before) return res.status(404).json({ error: 'Order not found' });

  const saved = await saveOrder(order, {
    ...(trackingNumber && { trackingNumber: String(trackingNumber).trim(), status: 'shipped', shippedAt: new Date().toISOString() }),
    ...(carrier && { carrier }),
    ...(status && { status }),
  });
  // Email the customer the first time a tracking number is added (or when it changes).
  let emailed = false;
  if (saved.trackingNumber && saved.trackingNumber !== before.trackingNumber) {
    emailed = await sendEmail({ to: saved.email, ...shippedEmail(saved) }).catch(() => false);
    if (emailed) await saveOrder(order, { shippedEmailAt: new Date().toISOString() });
  }
  return res.status(200).json({ ...saved, emailed });
}
