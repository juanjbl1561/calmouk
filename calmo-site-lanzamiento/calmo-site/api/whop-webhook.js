// POST /api/whop-webhook — Whop calls this when a payment succeeds and we store the order.
// In Whop: Developer → Webhooks → URL https://YOUR-DOMAIN/api/whop-webhook, event "payment.succeeded".
// Copy the webhook secret into Vercel as WHOP_WEBHOOK_SECRET.
import crypto from 'node:crypto';
import { saveOrder, getOrder, withOrderEmailLock } from '../lib/store.js';
import { sendConfirmation } from '../lib/order-email.js';
import { SITE_URL } from '../lib/site.js';

export const config = { api: { bodyParser: false } };

async function raw(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

function verify(body, headers, secret) {
  const id = headers['webhook-id'];
  const timestamp = headers['webhook-timestamp'];
  const signatures = headers['webhook-signature'];
  if (typeof id !== 'string' || typeof timestamp !== 'string' || typeof signatures !== 'string') return false;
  if (!/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const key = secret.startsWith('whsec_') ? Buffer.from(secret.slice(6), 'base64') : secret;
  const expected = crypto.createHmac('sha256', key).update(id + '.' + timestamp + '.').update(body).digest('base64');
  return signatures.split(/\s+/).some(signature => {
    const [version, value] = signature.split(',');
    return version === 'v1' && value?.length === expected.length &&
      crypto.timingSafeEqual(Buffer.from(value, 'ascii'), Buffer.from(expected, 'ascii'));
  });
}

const count = value => /^[0-3]$/.test(String(value)) ? Number(value) : null;

function chargedAmount(payment) {
  const money = payment.amount_charged ?? payment.final_amount ?? payment.total;
  const value = typeof money === 'object' ? money?.amount : money;
  const amount = typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
  const currency = String(money?.currency || payment.currency || '').toUpperCase();
  return { amount: Number.isFinite(amount) && amount >= 0 ? amount : null, currency: currency || null };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const body = await raw(req);
  const secret = process.env.WHOP_WEBHOOK_SECRET;
  if (!secret || !verify(body, req.headers, secret)) return res.status(401).json({ error: 'Invalid signature' });

  let evt;
  try { evt = JSON.parse(body.toString('utf8')); }
  catch { return res.status(400).json({ error: 'Invalid event body' }); }
  const type = evt.type || evt.action;
  if (type !== 'payment.succeeded') return res.status(200).json({ ignored: type });

  const p = evt.data || {};
  const orderId = p.id;                                   // Whop payment id = the order number the customer sees
  const email = p.customer_email || p.user?.email || p.email || p.billing_address?.email;
  if (!/^pay_[a-z0-9]+$/i.test(orderId || '') || typeof email !== 'string' || !email.trim()) return res.status(200).json({ skipped: 'missing id or email' });

  const before = await getOrder(orderId);
  const charge = chargedAmount(p);
  const amount = charge.amount ?? before?.amount ?? null;
  const currency = charge.currency ?? before?.currency ?? null;
  const ship = p.shipping_address || p.shipping?.address || p.shipping || before?.shippingAddress || null;
  const metadata = { ...before?.metadata, ...p.metadata };
  const square = count(metadata.calmo_square_kits ?? metadata.square_kits ?? before?.kitShapes?.square);
  const round = count(metadata.calmo_round_kits ?? metadata.round_kits ?? before?.kitShapes?.round);
  const hasShape = square !== null && round !== null && square + round > 0 && square + round <= 3;
  const shape = hasShape ? (square && round ? 'Mixed' : round ? 'Round' : 'Square') : metadata.shape || before?.shape || null;
  await saveOrder(orderId, {
    order: orderId,
    email: email.trim().toLowerCase(),
    name: ship?.name || p.user?.name || before?.name || null,
    shippingAddress: ship,
    ...(!before?.status && { status: 'processing', preparingAt: new Date().toISOString() }),
    amount,
    currency,
    planId: p.variant_id || p.plan?.id || p.plan_id || before?.planId || null,
    product: p.product?.title || before?.product || null,
    shape,
    square_kits: hasShape ? square : null,
    round_kits: hasShape ? round : null,
    ...(hasShape && { kitShapes: { square, round } }),
    kits: hasShape ? square + round : count(metadata.kits) || before?.kits || null,
    metadata,
    createdAt: before?.createdAt || p.created_at || new Date().toISOString(),
  });

  const emailed = await sendConfirmation(orderId).catch(error => {
    console.error('Confirmation email error', error.name);
    return false;
  });

  // Purchase to Meta through the Conversions API (works even if the browser blocked the pixel).
  let metaSent = true;
  if (amount > 0 && currency === 'GBP') {
    metaSent = await withOrderEmailLock(orderId, 'meta-purchase', async () => {
      const order = await getOrder(orderId);
      if (order.metaPurchaseSentAt) return true;
      const sent = await sendMetaPurchase({
        orderId: order.order, email: order.email, amount: order.amount, currency: order.currency,
        ship: order.shippingAddress, createdAt: order.createdAt,
      });
      if (sent) await saveOrder(orderId, { metaPurchaseSentAt: new Date().toISOString() });
      return sent;
    }).catch(() => false);
  }
  if (!metaSent) return res.status(502).json({ error: 'Meta Purchase not confirmed' });
  if (!emailed) return res.status(502).json({ error: 'Confirmation email not sent' });
  return res.status(200).json({ ok: true });
}

const sha = v => v ? crypto.createHash('sha256').update(String(v).trim().toLowerCase()).digest('hex') : undefined;

async function sendMetaPurchase({ orderId, email, amount, currency, ship, createdAt }) {
  const token = process.env.META_CAPI_TOKEN;
  const pixel = process.env.META_PIXEL_ID || '2210559306334127';
  if (!token) return;
  const user_data = {
    em: [sha(email)],
    country: [sha((ship?.country || 'gb').slice(0, 2))],
    ...(ship?.postal_code && { zp: [sha(String(ship.postal_code).replace(/\s/g, ''))] }),
    ...(ship?.city && { ct: [sha(String(ship.city).replace(/\s/g, ''))] }),
  };
  const body = {
    data: [{
      event_name: 'Purchase',
      event_time: Math.floor((Date.parse(createdAt) || Date.now()) / 1000),
      event_id: String(orderId),             // same id = Meta drops duplicates
      action_source: 'website',
      event_source_url: SITE_URL,
      user_data,
      custom_data: { currency, value: amount, order_id: String(orderId) },
    }],
    ...(process.env.META_TEST_EVENT_CODE && { test_event_code: process.env.META_TEST_EVENT_CODE }),
  };
  const r = await fetch(`https://graph.facebook.com/v21.0/${pixel}/events?access_token=${encodeURIComponent(token)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!r.ok) { console.error('Meta CAPI error', r.status); return false; }
  const result = await r.json();
  return result.events_received === 1;
}
