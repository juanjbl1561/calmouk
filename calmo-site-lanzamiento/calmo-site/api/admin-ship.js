// POST /api/admin-ship — you (or your supplier) add the tracking number once the kit ships.
// Header:  Authorization: Bearer <ADMIN_TOKEN>
// Body:    { "order": "pay_XXXX", "trackingNumber": "AB123456789GB", "carrier": "Royal Mail" }
import { getOrder, saveOrder } from '../lib/store.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!process.env.ADMIN_TOKEN || token !== process.env.ADMIN_TOKEN) return res.status(401).json({ error: 'Unauthorized' });

  const { order, trackingNumber, carrier, status } = req.body || {};
  if (!order) return res.status(400).json({ error: 'order is required' });
  if (!(await getOrder(order))) return res.status(404).json({ error: 'Order not found' });

  const saved = await saveOrder(order, {
    ...(trackingNumber && { trackingNumber: String(trackingNumber).trim(), status: 'shipped', shippedAt: new Date().toISOString() }),
    ...(carrier && { carrier }),
    ...(status && { status }),
  });
  return res.status(200).json(saved);
}
