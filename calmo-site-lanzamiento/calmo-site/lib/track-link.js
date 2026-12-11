import { createHmac, timingSafeEqual } from 'node:crypto';
import { SITE_URL } from './site.js';

function sign(order) {
  const secret = process.env.TRACKING_LINK_SECRET || process.env.ADMIN_TOKEN;
  if (!secret || !/^pay_[a-z0-9]{1,60}$/i.test(order || '')) return null;
  return createHmac('sha256', secret).update('calmo:track:v1:' + order.toLowerCase()).digest('base64url');
}

export function isTrackingTokenValid(order, token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
  const expected = sign(order);
  return Boolean(expected && timingSafeEqual(Buffer.from(token), Buffer.from(expected)));
}

export function trackLink(order) {
  const url = new URL('/track', SITE_URL);
  url.searchParams.set('order', order);
  const token = sign(order);
  if (token) url.searchParams.set('t', token);
  return url.href;
}
