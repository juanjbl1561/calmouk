import { randomUUID } from 'node:crypto';
import { confirmationEmail, deliveredEmail, sendEmail } from './email.js';
import { getOrder, saveOrder, withOrderEmailLock } from './store.js';

export async function sendConfirmation(order, { force = false, replay = false } = {}) {
  return withOrderEmailLock(order, 'confirmation', async () => {
    const record = await getOrder(order);
    if (!record?.email) return false;
    if (replay && record.confirmationTestResentAt) return true;
    if (!force && (record.confirmationSent || record.confirmationSentAt)) return true;
    const id = record.order.toLowerCase();
    const key = replay ? 'calmo-private-link/' + id :
      force ? 'calmo-confirmation-manual/' + randomUUID() : 'calmo-confirmation/' + id;
    const sent = await sendEmail({
      to: record.email, ...confirmationEmail(record), idempotencyKey: key,
    });
    if (sent) {
      const timestamp = new Date().toISOString();
      await saveOrder(order, {
        confirmationSent: true, confirmationSentAt: timestamp,
        ...(replay ? { confirmationTestResentAt: timestamp } : {}),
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
