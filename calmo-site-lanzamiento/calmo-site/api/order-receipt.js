import { getOrder } from '../lib/store.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') return res.status(405).end();
  const { order, receipt } = req.body || {};
  if (!/^pay_[a-z0-9]{1,60}$/i.test(order || '') || !/^[a-f0-9]{48}$/.test(receipt || '')) {
    return res.status(404).end();
  }
  const saved = await getOrder(order);
  if (saved?.metadata?.calmo_receipt !== receipt) return res.status(404).end();
  const square = saved.square_kits;
  const round = saved.round_kits;
  return res.status(200).json({
    order: saved.order, shape: saved.shape || null, square, round,
    kits: saved.kits || ((square || 0) + (round || 0)) || Number(saved.metadata?.kits) || null,
    amount: saved.amount, currency: saved.currency, email: saved.email || null,
  });
}
