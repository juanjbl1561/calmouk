// POST /api/whop-webhook — Whop calls this when a payment succeeds and we store the order.
// In Whop: Developer → Webhooks → URL https://YOUR-DOMAIN/api/whop-webhook, event "payment.succeeded".
// Copy the webhook secret into Vercel as WHOP_WEBHOOK_SECRET.
import crypto from 'node:crypto';
import { saveOrder, getOrder } from '../lib/store.js';
import { sendEmail, confirmationEmail } from '../lib/email.js';

export const config = { api: { bodyParser: false } };

const raw = req => new Promise((ok, ko) => { let b = ''; req.on('data', c => (b += c)); req.on('end', () => ok(b)); req.on('error', ko); });

// Whop signs webhooks with the Standard Webhooks scheme (webhook-id / webhook-timestamp / webhook-signature).
function verify(body, h, secret) {
  const id = h['webhook-id'], ts = h['webhook-timestamp'], sig = h['webhook-signature'];
  if (!id || !ts || !sig) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = crypto.createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64');
  return sig.split(' ').some(s => {
    const v = s.split(',')[1] || '';
    return v.length === expected.length && crypto.timingSafeEqual(Buffer.from(v), Buffer.from(expected));
  });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const body = await raw(req);
  const secret = process.env.WHOP_WEBHOOK_SECRET;
  if (!secret || !verify(body, req.headers, secret)) return res.status(401).json({ error: 'Invalid signature' });

  const evt = JSON.parse(body);
  const type = evt.type || evt.action;
  if (!/payment\.succeeded/.test(type || '')) return res.status(200).json({ ignored: type });

  const p = evt.data || {};
  const orderId = p.id;                                   // Whop payment id = the order number the customer sees
  const email = p.user?.email || p.email || p.billing_address?.email;
  if (!orderId || !email) return res.status(200).json({ skipped: 'missing id or email' });

  const amount = Number(p.final_amount ?? p.total ?? p.subtotal ?? 0) || null;
  const currency = String(p.currency || 'gbp').toUpperCase();
  const ship = p.shipping_address || p.shipping || p.address || p.billing_address || null;
  const before = await getOrder(orderId).catch(() => null);
  const saved = await saveOrder(orderId, {
    email,
    name: p.user?.name || ship?.name || null,
    shippingAddress: ship,
    status: 'processing',
    amount,
    currency,
    planId: p.plan?.id || p.plan_id || null,
    product: p.product?.title || p.plan?.id || null,
    shape: p.metadata?.shape || null,
    supplierOrder: p.metadata?.supplier_order || null,
    metadata: p.metadata || null,
    createdAt: p.created_at || new Date().toISOString(),
  });

  // Calmo's own order confirmation (once per order, even if Whop retries the webhook).
  if (!before?.confirmationSentAt) {
    const m = confirmationEmail(saved);
    if (await sendEmail({ to: email, ...m }).catch(e => (console.error('confirm email', e), false))) {
      await saveOrder(orderId, { confirmationSentAt: new Date().toISOString() });
    }
  }

  // Purchase to Meta through the Conversions API (works even if the browser blocked the pixel).
  await sendMetaPurchase({ orderId, email, amount, currency, ship }).catch(e => console.error('Meta CAPI', e));
  return res.status(200).json({ ok: true });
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
      event_source_url: process.env.SITE_URL || 'https://calmo.co.uk/',
      user_data,
      custom_data: { currency, value: amount || 0, order_id: String(orderId) },
    }],
    ...(process.env.META_TEST_EVENT_CODE && { test_event_code: process.env.META_TEST_EVENT_CODE }),
  };
  const r = await fetch(`https://graph.facebook.com/v21.0/${pixel}/events?access_token=${encodeURIComponent(token)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!r.ok) console.error('Meta CAPI error', r.status, await r.text());
}
