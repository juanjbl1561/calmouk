import { randomUUID } from 'node:crypto';
import { confirmationEmail, deliveredEmail, shippedEmail, sendEmail } from './email.js';
import { getOrder, saveOrder, withOrderEmailLock } from './store.js';

export async function sendConfirmation(order, { force = false } = {}) {
  return withOrderEmailLock(order, 'confirmation', async () => {
    const record = await getOrder(order);
    if (!record?.email) return false;
    if (!force && (record.confirmationSent || record.confirmationSentAt)) return true;
    const id = record.order.toLowerCase();
    const key = force ? 'calmo-confirmation-manual/' + randomUUID() : 'calmo-confirmation/' + id;
    const sent = await sendEmail({
      to: record.email, ...confirmationEmail(record), idempotencyKey: key,
    });
    if (sent) {
      const timestamp = new Date().toISOString();
      await saveOrder(order, {
        confirmationSent: true, confirmationSentAt: timestamp,
      });
    }
    return sent;
  });
}

export async function sendDelivered(order) {
  return withOrderEmailLock(order, 'delivered', async () => {
    const record = await getOrder(order);
    if (!record?.email || !record.trackingNumber || record.status !== 'delivered') return false;
    if (record.deliveredEmailAt) return true;
    const sent = await sendEmail({
      to: record.email, ...deliveredEmail(record), idempotencyKey: 'calmo-delivered/' + record.order.toLowerCase(),
    });
    if (sent) await saveOrder(order, { deliveredEmailAt: new Date().toISOString() });
    return sent;
  });
}

export async function sendDispatch(order, number) {
  return withOrderEmailLock(order, 'dispatch', async () => {
    const record = await getOrder(order);
    if (!record?.email || !number || record.trackingNumber !== number) return false;
    if (record.shippedEmailAt || record.shippedEmailTrackingNumber) return false;
    const sent = await sendEmail({
      to: record.email, ...shippedEmail(record),
      idempotencyKey: 'calmo-shipped/' + record.order.toLowerCase() + '/' + number,
    });
    if (sent) await saveOrder(order, {
      shippedEmailAt: new Date().toISOString(),
      shippedEmailTrackingNumber: number,
    });
    return sent;
  });
}
