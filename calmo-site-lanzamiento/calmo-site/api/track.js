// POST /api/track  { order, email }  → status of the order and carrier events.
import { getOrder } from '../lib/store.js';

const TRACK17_KEY = process.env.TRACK17_API_KEY; // 17TRACK API key (api.17track.net)

async function carrierEvents(number) {
  if (!TRACK17_KEY || !number) return null;
  const headers = { '17token': TRACK17_KEY, 'Content-Type': 'application/json' };
  const base = 'https://api.17track.net/track/v2.2';
  // Registering twice is harmless; 17TRACK only returns data for registered numbers.
  await fetch(`${base}/register`, { method: 'POST', headers, body: JSON.stringify([{ number }]) }).catch(() => {});
  const r = await fetch(`${base}/gettrackinfo`, { method: 'POST', headers, body: JSON.stringify([{ number }]) });
  if (!r.ok) return null;
  const d = await r.json();
  const info = d?.data?.accepted?.[0]?.track_info;
  if (!info) return null;
  const events = (info.tracking?.providers?.[0]?.events || []).map(e => ({
    time: e.time_iso || e.time_utc,
    description: e.description,
    location: e.location,
  }));
  const map = { Delivered: 'delivered', OutForDelivery: 'out_for_delivery', InTransit: 'in_transit', Exception: 'exception', DeliveryFailure: 'exception' };
  return { status: map[info.latest_status?.status] || 'shipped', events };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const { order, email } = req.body || {};
  if (!order || !email) return res.status(400).json({ error: 'Please enter your order number and email.' });

  try {
    const o = await getOrder(order);
    // Same answer for "not found" and "wrong email", so nobody can probe other people's orders.
    if (!o || String(o.email).toLowerCase() !== String(email).trim().toLowerCase()) {
      return res.status(404).json({ error: 'We couldn’t find an order with those details. Please check your confirmation email.' });
    }
    const live = await carrierEvents(o.trackingNumber).catch(() => null);
    return res.status(200).json({
      order: o.order,
      status: live?.status || o.status || 'processing',
      carrier: o.carrier || null,
      trackingNumber: o.trackingNumber || null,
      events: live?.events || [],
    });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Tracking is temporarily unavailable. Please try again shortly.' });
  }
}
