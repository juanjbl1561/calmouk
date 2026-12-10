// Order storage on Upstash Redis (add it from Vercel → Storage → Marketplace → Upstash Redis).
// Vercel injects KV_REST_API_URL and KV_REST_API_TOKEN when you connect it.
const URL_ = process.env.KV_REST_API_URL;
const TOKEN = process.env.KV_REST_API_TOKEN;

async function redis(cmd) {
  if (!URL_ || !TOKEN) throw new Error('Storage is not configured');
  const r = await fetch(URL_, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  const d = await r.json();
  if (d.error) throw new Error(d.error);
  return d.result;
}

const key = id => `order:${String(id).trim().toUpperCase()}`;

export async function getOrder(id) {
  const v = await redis(['GET', key(id)]);
  return v ? JSON.parse(v) : null;
}

export async function saveOrder(id, data) {
  const current = (await getOrder(id)) || {};
  const next = { ...current, ...data, order: String(id).trim().toUpperCase(), updatedAt: new Date().toISOString() };
  await redis(['SET', key(id), JSON.stringify(next)]);
  return next;
}

// Webhook retries must not replace a saved order or roll back its shipment status.
export async function saveOrderIfAbsent(id, data) {
  const order = String(id).trim().toUpperCase();
  const next = { ...data, order, updatedAt: new Date().toISOString() };
  return (await redis(['SET', key(id), JSON.stringify(next), 'NX'])) === 'OK';
}
