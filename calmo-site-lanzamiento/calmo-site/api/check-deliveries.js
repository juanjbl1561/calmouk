import { timingSafeEqual } from 'node:crypto';
import { deferDelivery, dueDeliveries, saveOrder, saveParcelCache } from '../lib/store.js';
import { sendDelivered } from '../lib/order-email.js';
import { parcelStatus, trackingNumber } from '../lib/tracking.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') return res.status(405).end();
  const expected = process.env.CRON_SECRET;
  const provided = (req.headers.authorization || '').replace(/^Bearer /, '');
  if (!expected || Buffer.byteLength(provided) !== Buffer.byteLength(expected) ||
    !timingSafeEqual(Buffer.from(provided), Buffer.from(expected))) return res.status(401).end();

  const orders = await dueDeliveries();
  for (let offset = 0; offset < orders.length; offset += 4) {
    await Promise.allSettled(orders.slice(offset, offset + 4).map(async order => {
      await deferDelivery(order.order);
      const number = trackingNumber(order.trackingNumber);
      if (!number || order.deliveredEmailAt) return;
      if (order.status === 'delivered') { await sendDelivered(order.order); return; }
      const parcel = await parcelStatus(number);
      if (parcel?.hasEvents) await saveParcelCache(number, parcel);
      if (parcel?.status === 'delivered') {
        await saveOrder(order.order, { status: 'delivered', deliveredAt: parcel.dates?.delivered || null });
        await sendDelivered(order.order);
      }
    }));
  }
  return res.status(200).json({ checked: orders.length });
}
