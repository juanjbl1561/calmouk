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
const orderIndex = 'calmo:order-index';
const deliveryQueue = 'calmo:delivery-queue';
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
if not order.supplierOrder then order.supplierOrder = '' end
redis.call('ZADD', KEYS[2], 'NX', ARGV[3], KEYS[1])
if order.trackingNumber and order.trackingNumber ~= cjson.null and not order.deliveredEmailAt then
  redis.call('ZADD', KEYS[3], 'NX', ARGV[4], KEYS[1])
else
  redis.call('ZREM', KEYS[3], KEYS[1])
end
local result = cjson.encode(order)
redis.call('SET', KEYS[1], result)
return result`;
  return JSON.parse(await redis([
    'EVAL', merge, 3, key(id), orderIndex, deliveryQueue, JSON.stringify({ ...data, updatedAt: new Date().toISOString() }),
    String(id).trim(), Date.parse(data.createdAt) || Date.now(), Date.now(),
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

async function indexOlderOrders() {
  if (await redis(['GET', 'calmo:order-index:complete:v2'])) return;
  let cursor = '0';
  do {
    const [next, keys] = await redis(['SCAN', cursor, 'MATCH', 'order:PAY_*', 'COUNT', 150]);
    if (keys.length) {
      const values = await redis(['MGET', ...keys]);
      const entries = keys.flatMap((storedKey, i) => {
        if (!values[i]) return [];
        const order = JSON.parse(values[i]);
        return [Date.parse(order.createdAt || order.updatedAt) || 0, storedKey];
      });
      if (entries.length) await redis(['ZADD', orderIndex, 'NX', ...entries]);
      const pending = keys.flatMap((storedKey, i) => {
        if (!values[i]) return [];
        const order = JSON.parse(values[i]);
        return order.trackingNumber && !order.deliveredEmailAt ? [Date.now(), storedKey] : [];
      });
      if (pending.length) await redis(['ZADD', deliveryQueue, 'NX', ...pending]);
    }
    cursor = String(next);
  } while (cursor !== '0');
  await redis(['SET', 'calmo:order-index:complete:v2', '1']);
}
export async function listOrders({ offset = 0, withoutTracking = false } = {}) {
  await indexOlderOrders();
  const limit = 25;
  const page = [];
  let pos = offset;
  for (;;) {
    const keys = await redis(['ZREVRANGE', orderIndex, pos, pos + limit - 1]);
    if (!keys.length) return { orders: page, next: null };
    for (const raw of await redis(['MGET', ...keys])) {
      const order = raw ? JSON.parse(raw) : null;
      if (order && (!withoutTracking || !order.trackingNumber)) {
        if (page.length === limit) return { orders: page, next: pos };
        page.push(order);
      }
      pos++;
    }
    if (keys.length < limit) return { orders: page, next: null };
  }
}

export async function dueDeliveries() {
  await indexOlderOrders();
  const keys = await redis(['ZRANGEBYSCORE', deliveryQueue, '-inf', Date.now(), 'LIMIT', 0, 40]);
  if (!keys.length) return [];
  return (await redis(['MGET', ...keys])).flatMap(value => value ? [JSON.parse(value)] : []);
}

export function deferDelivery(order) {
  return redis(['ZADD', deliveryQueue, 'XX', Date.now() + 20 * 60 * 60 * 1000, key(order)]);
}
