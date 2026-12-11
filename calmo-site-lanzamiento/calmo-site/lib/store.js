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

// Preserve existing Redis keys for case-insensitive lookups. The order field keeps Whop’s spelling.
const key = id => `order:${String(id).trim().toUpperCase()}`;

export async function getOrder(id) {
  const v = await redis(['GET', key(id)]);
  return v ? JSON.parse(v) : null;
}

export async function saveOrder(id, data) {
  const current = (await getOrder(id)) || {};
  const next = { ...current, ...data, order: data.order ?? current.order ?? String(id).trim(), updatedAt: new Date().toISOString() };
  await redis(['SET', key(id), JSON.stringify(next)]);
  return next;
}

export async function getParcelCache(number) {
  const value = await redis(['GET', 'parcel:' + number]);
  if (!value) return null;
  const { checkedAt, parcel } = JSON.parse(value);
  return { fresh: Date.now() - checkedAt < (parcel?.hasEvents ? 3 * 60 : 15) * 60_000, parcel };
}

export async function saveParcelCache(number, parcel) {
  await redis(['SET', 'parcel:' + number, JSON.stringify({ checkedAt: Date.now(), parcel }), 'EX', 90 * 86400]);
}
