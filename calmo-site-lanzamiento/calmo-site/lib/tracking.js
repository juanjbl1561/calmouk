const BASE = 'https://api.track123.com/gateway/open-api/tk/v2.1/track';
const CARRIERS = {
  'royal-mail': ['Royal Mail', 'https://www.royalmail.com/track-your-item#/tracking-results/'],
  evri: ['Evri', 'https://www.evri.com/track/parcel/'],
  yodel: ['Yodel', 'https://www.yodel.co.uk/track/'],
  'dpd-uk': ['DPD', 'https://track.dpd.co.uk/'],
};
const STATUS = {
  IN_TRANSIT: 'in_transit', WAITING_DELIVERY: 'out_for_delivery',
  DELIVERED: 'delivered', DELIVERY_FAILED: 'exception', ABNORMAL: 'exception',
};
const EVENT_STATUS = {
  INFO_RECEIVED: 'preparing', IN_TRANSIT: 'in_transit', WAITING_DELIVERY: 'out_for_delivery',
  DELIVERED: 'delivered', DELIVERY_FAILED: 'exception', ABNORMAL: 'exception',
};
const STAGES = {
  INFO_RECEIVED: 'preparing', IN_TRANSIT: 'shipped',
  WAITING_DELIVERY: 'shipped', DELIVERED: 'delivered',
};
export const trackingNumber = value => /^[A-Z0-9-]{5,50}$/i.test(String(value || '').trim())
  ? String(value).trim().toUpperCase() : null;

function date(value) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

async function request(path, body) {
  const key = process.env.TRACKING_API_KEY;
  if (!key) return null;
  const response = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Track123-Api-Secret': key, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(4000),
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error('Track123 request failed: ' + response.status);
  const result = await response.json();
  if (result.code !== '00000') throw new Error('Track123 rejected the request');
  return result.data;
}

export async function registerTracking(number) {
  const data = await request('/import', [{ trackNo: number }]);
  if (!data) return false;
  if (data.accepted?.some(item => item.trackNo === number)) return true;
  const existing = await findTracking(number);
  if (existing) return true;
  throw new Error('Track123 did not register the parcel');
}

async function findTracking(number) {
  const data = await request('/query', { trackNoInfos: [{ trackNo: number }] });
  return data?.accepted?.content?.find(item => item.trackNo === number) || null;
}

export async function parcelStatus(number) {
  const parcel = await findTracking(number);
  if (!parcel) return null;
  const lastMile = parcel.lastMileInfo;
  const courier = CARRIERS[lastMile?.openApiWayBillInfo?.courierCode];
  const localNumber = trackingNumber(lastMile?.lmTrackNo);
  const checkpoints = [
    ...parcel.localLogisticsInfo?.trackingDetails || [],
    ...lastMile?.openApiWayBillInfo?.trackingDetails || [],
  ];
  const dates = {};
  const events = new Map();
  for (const item of checkpoints) {
    const code = String(item.transitSubStatus || '').replace(/_\d+$/, '');
    const stage = STAGES[code];
    const time = date(item.eventTimeZeroUTC);
    if (stage && time && (!dates[stage] || time < dates[stage])) dates[stage] = time;
    const status = EVENT_STATUS[code];
    if (status && time) events.set(status + time, { status, time });
  }
  const delivery = date(parcel.deliveredTime);
  if (delivery) {
    dates.delivered ||= delivery;
    if (![...events.values()].some(event => event.status === 'delivered')) events.set('delivered' + delivery, { status: 'delivered', time: delivery });
  }
  return {
    status: STATUS[parcel.transitStatus] || null,
    dates,
    events: [...events.values()].sort((a,b) => b.time.localeCompare(a.time)).slice(0, 20),
    hasEvents: checkpoints.length > 0 || Boolean(STATUS[parcel.transitStatus]),
    ...(courier && localNumber ? {
      lastMile: { number: localNumber, carrier: courier[0], url: courier[1] + encodeURIComponent(localNumber) },
    } : {}),
  };
}
