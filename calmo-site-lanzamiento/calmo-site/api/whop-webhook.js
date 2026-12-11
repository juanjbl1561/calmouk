// POST /api/whop-webhook — store orders reported by Whop after a successful payment.
import crypto from 'node:crypto';
import { saveOrderIfAbsent } from '../lib/store.js';

export const config = { api: { bodyParser: false } };

async function raw(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

function verify(body, headers, secret) {
  const id = headers['webhook-id'];
  const timestamp = headers['webhook-timestamp'];
  const signature = headers['webhook-signature'];
  if (typeof id !== 'string' || typeof timestamp !== 'string' || !/^\d+$/.test(timestamp) ||
      typeof signature !== 'string' || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;

  // Whop signs with the literal ws_ secret, including its prefix.
  const key = secret.startsWith('whsec_')
    ? Buffer.from(secret.slice('whsec_'.length), 'base64')
    : Buffer.from(secret, 'utf8');
  if (!key.length) return false;
  const expected = crypto.createHmac('sha256', key).update(id + '.' + timestamp + '.').update(body).digest('base64');
  return signature.split(/\s+/).some(entry => {
    const [version, value, extra] = entry.split(',');
    return version === 'v1' && extra === undefined && typeof value === 'string' &&
      Buffer.byteLength(value) === expected.length &&
      crypto.timingSafeEqual(Buffer.from(value), Buffer.from(expected));
  });
}

function paymentAmount(payment) {
  const money = payment.amount_charged ?? payment.final_amount ?? payment.total ?? payment.subtotal;
  const value = typeof money === 'object' && money !== null ? money.amount : money;
  const currency = String(money?.currency ?? payment.currency ?? '').trim().toUpperCase();
  if ((typeof value !== 'number' && typeof value !== 'string') ||
      (typeof value === 'string' && !/^\d+(?:\.\d+)?$/.test(value.trim()))) return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 && /^[A-Z]{3}$/.test(currency) ? { amount, currency } : null;
}

const KIT_COUNT_BY_PLAN = {
  plan_BlXaixqwOxAXk: 1,
  plan_xGEihqlPI0FvR: 2,
  plan_Ghd9r1yZ7FAFJ: 3,
};

function readKitShapes(planId, metadata) {
  const kits = KIT_COUNT_BY_PLAN[planId];
  const square = metadata?.calmo_square_kits;
  const round = metadata?.calmo_round_kits;
  if (!kits || typeof square !== 'string' || typeof round !== 'string'
    || !/^[0-3]$/.test(square) || !/^[0-3]$/.test(round)
    || Number(square) + Number(round) !== kits) return null;
  return { square: Number(square), round: Number(round) };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const body = await raw(req);
  const secret = process.env.WHOP_WEBHOOK_SECRET;
  if (!secret || !verify(body, req.headers, secret)) return res.status(401).json({ error: 'Invalid signature' });

  let evt;
  try {
    evt = JSON.parse(body);
  } catch {
    return res.status(400).json({ error: 'Invalid event body' });
  }
  const type = evt?.type ?? evt?.action;
  if (type !== 'payment.succeeded') return res.status(200).json({ ignored: type });
  const payment = evt.data ?? {};
  const orderId = payment.id;
  const customerEmail = payment.customer_email ?? payment.user?.email ?? payment.email ?? payment.billing_address?.email;
  const email = typeof customerEmail === 'string' ? customerEmail.trim() : '';
  const money = paymentAmount(payment);
  if (typeof orderId !== 'string' || !/^pay_\w+$/.test(orderId) || !email || !money) {
    return res.status(422).json({ error: 'Missing payment ID, customer email, or amount' });
  }

  const ship = payment.shipping_address ?? payment.shipping ?? payment.address ?? null;
  const planId = payment.variant_id ?? payment.plan?.id ?? payment.plan_id ?? null;
  const kitShapes = readKitShapes(planId, payment.metadata);
  let saved;
  try {
    saved = await saveOrderIfAbsent(orderId, {
      email,
      name: ship?.name ?? payment.user?.name ?? null,
      shippingAddress: ship,
      status: 'processing',
      ...money,
      planId,
      ...(kitShapes && { kitShapes }),
      product: payment.product?.title ?? payment.product_id ?? null,
      createdAt: payment.paid_at ?? payment.created_at ?? new Date().toISOString(),
    });
  } catch {
    console.error('Whop webhook could not save order in Redis');
    return res.status(503).json({ error: 'Order storage unavailable' });
  }
  if (saved) console.info('Whop order saved in Redis');

  // Meta deduplicates webhook retries with the Whop payment ID.
  await sendMetaPurchase({ orderId, email, ...money, ship }).catch(error => console.error('Meta CAPI', error.message));
  return res.status(200).json({ ok: true, saved });
}

const sha = v => v ? crypto.createHash('sha256').update(String(v).trim().toLowerCase()).digest('hex') : undefined;

async function sendMetaPurchase({ orderId, email, amount, currency, ship }) {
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
      event_time: Math.floor(Date.now() / 1000),
      event_id: String(orderId),             // same id = Meta drops duplicates
      action_source: 'website',
      event_source_url: process.env.SITE_URL || 'https://calmo.uk/',
      user_data,
      custom_data: { currency, value: amount || 0, order_id: String(orderId) },
    }],
    ...(process.env.META_TEST_EVENT_CODE && { test_event_code: process.env.META_TEST_EVENT_CODE }),
  };
  const r = await fetch(`https://graph.facebook.com/v21.0/${pixel}/events?access_token=${encodeURIComponent(token)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error('Meta CAPI returned HTTP ' + r.status);
}
