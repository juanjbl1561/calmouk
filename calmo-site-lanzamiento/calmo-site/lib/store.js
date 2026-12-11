import { randomUUID } from 'node:crypto';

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
  const merge = `
local existing = redis.call('GET', KEYS[1])
local order = existing and cjson.decode(existing) or {}
local changes = cjson.decode(ARGV[1])
for key, value in pairs(changes) do order[key] = value end
if not order.order then order.order = ARGV[2] end
local result = cjson.encode(order)
redis.call('SET', KEYS[1], result)
return result`;
  return JSON.parse(await redis([
    'EVAL', merge, 1, key(id), JSON.stringify({ ...data, updatedAt: new Date().toISOString() }),
    String(id).trim(),
  ]));
}

export async function withOrderEmailLock(id, type, send) {
  const lock = `email-lock:${type}:${key(id)}`;
  const owner = randomUUID();
  if (!await redis(['SET', lock, owner, 'NX', 'EX', 90])) return false;
  try {
    return await send();
  } finally {
    await redis(['EVAL',
      "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end",
      1, lock, owner]).catch(() => {});
  }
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
