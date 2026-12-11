// POST /api/checkout-config  { kits, sq, rd }
// Creates a Whop checkout session that carries the customer's shape choice as metadata,
// so every payment in Whop shows exactly what to order from the supplier.
// Needs WHOP_API_KEY in Vercel (Whop → Developer → API keys, permission checkout_configuration:create).

import { randomBytes } from 'node:crypto';
import { SITE_URL } from '../lib/site.js';

// Keep in sync with PLANS in checkout.html and index.html.
const PLANS = { 1: 'plan_BlXaixqwOxAXk', 2: 'plan_xGEihqlPI0FvR', 3: 'plan_Ghd9r1yZ7FAFJ' };
const MAGNETS = { 1: 16, 2: 30, 3: 45 }; // magnets per bundle, as sold on the landing page

const n = v => Math.max(0, Math.min(3, parseInt(v, 10) || 0));

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const key = process.env.WHOP_API_KEY;
  if (!key) return res.status(503).json({ error: 'WHOP_API_KEY not set' });

  let body;
  try { body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; }
  catch { return res.status(400).json({ error: 'Invalid checkout selection' }); }
  body ||= {};
  const kits = n(body.kits);
  let sq = n(body.sq), rd = n(body.rd);
  if (!PLANS[kits]) return res.status(400).json({ error: 'kits must be 1, 2 or 3' });
  if (sq + rd !== kits) return res.status(400).json({ error: 'Shape quantities must match the kit count' });

  const shape = sq && rd ? 'Mixed' : rd ? 'Round' : 'Square';
  const supplier = [sq && `${sq} x Square kit (16 magnets)`, rd && `${rd} x Round kit (16 magnets)`].filter(Boolean).join(' + ');
  const receipt = randomBytes(24).toString('hex');
  const redirect = `/thank-you?kits=${kits}&receipt=${receipt}`;
  const metadata = {
    shape,
    calmo_receipt: receipt,
    square_kits: String(sq),
    round_kits: String(rd),
    calmo_square_kits: String(sq),
    calmo_round_kits: String(rd),
    kits: String(kits),
    magnets: String(MAGNETS[kits]),
    supplier_order: supplier,
  };

  const r = await fetch('https://api.whop.com/api/v1/checkout_configurations', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'Api-Version-Date': '2026-12-09-3' },
    body: JSON.stringify({ mode: 'payment', account_id: 'biz_IIncuDJF5cILly', variant_id: PLANS[kits], metadata, redirect_url: SITE_URL + redirect }),
  });
  if (!r.ok) {
    console.error('Whop checkout_configurations', r.status);
    return res.status(502).json({ error: 'Could not create checkout session' });
  }
  const d = await r.json();
  if (!d.id) return res.status(502).json({ error: 'Whop did not return a checkout session' });
  const url = d.purchase_url ? new URL(d.purchase_url, 'https://whop.com').toString() : null;
  return res.status(200).json({ id: d.id, url, redirect: SITE_URL + redirect });
}
