// POST /api/track { order, email }: authenticated lookup with only Calmo statuses and dates.
import { getOrder, getParcelCache, saveParcelCache, saveOrder } from '../lib/store.js';
import { parcelStatus, trackingNumber } from '../lib/tracking.js';

import { isTrackingTokenValid } from '../lib/track-link.js';
import { sendDelivered } from '../lib/order-email.js';

const STATES = ['pending','processing','shipped','in_transit','out_for_delivery','delivered','exception'];

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const { order, email, t } = req.body || {};
  if (typeof order !== 'string' || !order.trim()) return res.status(400).json({ error: 'Please enter your order number.' });
  const orderId = order.trim();
  const hasToken = isTrackingTokenValid(orderId, t);
  const buyerEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!hasToken && !buyerEmail) {
    if (t) return res.status(404).json({ error: 'This tracking link is invalid. Enter your order number and email below.' });
    return res.status(400).json({ error: 'Please enter your order number and email.' });
  }
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    const o = await getOrder(orderId);
    if (!o || (!hasToken && String(o.email).toLowerCase() !== buyerEmail)) {
      return res.status(404).json({ error: 'We couldn’t find an order with those details. Please check your confirmation email.' });
    }
    const number = trackingNumber(o.trackingNumber);
    let live = number ? await getParcelCache(number).catch(() => null) : null;
    if (number && !live?.fresh && process.env.TRACKING_API_KEY) {
      const latest = await parcelStatus(number).catch(() => null);
      if (latest?.hasEvents || !live?.parcel) {
        const parcel = latest || null;
        await saveParcelCache(number, parcel).catch(() => {});
        live = { parcel };
      }
    }
    const parcel = live?.parcel;
    const status = STATES.includes(o.status) ? o.status : 'processing';
    if (number && (status === 'delivered' || parcel?.status === 'delivered') && !o.deliveredEmailAt) {
      try {
        if (status !== 'delivered') await saveOrder(o.order, { status: 'delivered', deliveredAt: parcel?.dates?.delivered || null });
        await sendDelivered(o.order);
      } catch (error) { console.error('Delivered email error', error.name); }
    }
    return res.status(200).json({
      order: o.order,
      status: status === 'delivered' ? status : parcel?.status || status,
      trackingNumber: parcel?.lastMile?.number || number,
      lastMile: parcel?.lastMile || null,
      dates: {
        confirmed: o.createdAt || null,
        preparing: parcel?.dates?.preparing || o.preparingAt || null,
        shipped: parcel?.dates?.shipped || o.shippedAt || null,
        delivered: parcel?.dates?.delivered || o.deliveredAt || null,
      },
      events: parcel?.events || [],
      hasCarrierEvents: Boolean(parcel?.hasEvents),
    });
  } catch (error) {
    console.error('Tracking lookup failed', error.name);
    return res.status(500).json({ error: 'Tracking is temporarily unavailable. Please try again shortly.' });
  }
}
