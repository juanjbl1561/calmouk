// Calmo's own customer emails, sent through Resend (resend.com).
import { SITE_URL, FROM, REPLY_TO } from './site.js';
import { trackLink } from './track-link.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n, cur = 'GBP') => (n == null ? '' : new Intl.NumberFormat('en-GB', { style: 'currency', currency: cur }).format(n));

export async function sendEmail({ to, subject, html, idempotencyKey }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) { console.warn('RESEND_API_KEY not set, email skipped'); return false; }
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey }) },
    body: JSON.stringify({
      from: FROM,
      reply_to: REPLY_TO,
      to: [to], subject, html,
    }),
  });
  if (!r.ok) { console.error('Resend error', r.status); return false; }
  return true;
}

function layout(title, inner) {
  return `<!doctype html><html><body style="margin:0;background:#f7f3eb;font-family:Arial,Helvetica,sans-serif;color:#252a26">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7f3eb;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:14px;border:1px solid #e2ded6">
<tr><td align="center" style="padding:22px 24px 8px;text-align:center"><img src="${SITE_URL}/assets/calmo-logo-email.png" width="110" height="48" alt="Calmo" style="display:block;border:0"></td></tr>
<tr><td style="padding:8px 28px 4px"><h1 style="font-size:22px;margin:0 0 10px;color:#173f35">${title}</h1>${inner}</td></tr>
<tr><td style="padding:18px 28px 24px;font-size:12px;color:#656a64;border-top:1px solid #e2ded6">
Questions? Just reply to this email or write to <a href="mailto:${REPLY_TO}" style="color:#173f35">${REPLY_TO}</a>. We reply within 24 hours.<br>
Calmo is a trading name of JBECOM GROUP LLC.</td></tr>
</table></td></tr></table></body></html>`;
}

const button = (href, label) =>
  `<p style="margin:20px 0"><a href="${href}" style="display:inline-block;background:#173f35;color:#ffffff;text-decoration:none;font-weight:bold;border-radius:10px;padding:13px 22px">${label}</a></p>`;

export function confirmationEmail(o) {
  const first = (o.name || '').split(' ')[0];
  const track = trackLink(o.order);
  const kits = o.metadata?.kits ? `${o.metadata.kits} ${o.metadata.kits === '1' ? 'kit' : 'kits'}` : 'Calmo DIY Photo Magnet Kit';
  const shape = o.shape === 'Mixed' ? `${o.metadata?.square_kits} Square + ${o.metadata?.round_kits} Round` : (o.shape || '');
  const a = o.shippingAddress || {};
  const addr = [a.name, a.line1 || a.address_line1, a.line2 || a.address_line2, a.city, a.postal_code || a.postcode, a.country].filter(Boolean).map(esc).join('<br>');
  return {
    subject: `Order confirmed: your Calmo kit (${o.order})`,
    html: layout(`Thank you${first ? ', ' + esc(first) : ''}!`, `
<p style="margin:0 0 14px;font-size:15px;line-height:1.55">Your order is confirmed and we're getting your Calmo kit ready.</p>
<table role="presentation" width="100%" style="background:#f7f3eb;border-radius:10px;font-size:14px" cellpadding="12"><tr><td>
<b>Order number:</b> ${esc(o.order)}<br>
<b>Your kit:</b> Calmo DIY Photo Magnet Kit · ${esc(kits)}${shape ? ' · ' + esc(shape) : ''}${o.metadata?.magnets ? ' · ' + esc(o.metadata.magnets) + ' magnets' : ''}<br>
${o.amount != null ? `<b>Total paid:</b> ${money(o.amount, o.currency || 'GBP')}<br>` : ''}
${addr ? `<b>Delivering to:</b><br>${addr}` : ''}
</td></tr></table>
${Number(o.amount) > 0 ? `<p style="font-size:14px;line-height:1.55;margin:16px 0 0">If you paid by card, the charge may appear as <strong>WHOP* CALMOCOUK</strong> on your statement.</p>` : ''}
<p style="font-size:14px;line-height:1.55;margin:16px 0 0"><b>What happens next</b><br>
We prepare your kit within 1–3 working days, then email your tracking link as soon as it ships. Delivery usually takes 7–12 working days, free and tracked.</p>
${button(track, 'Track your order')}
<p style="font-size:13px;color:#656a64;margin:0">Something not right with your details? Reply to this email straight away and we'll fix it before it ships.</p>`),
  };
}

export function shippedEmail(o) {
  const first = (o.name || '').split(' ')[0];
  const track = trackLink(o.order);
  return {
    subject: `Your Calmo kit is on its way (${o.order})`,
    html: layout(`It's on its way${first ? ', ' + esc(first) : ''}!`, `
<p style="margin:0 0 14px;font-size:15px;line-height:1.55">Good news: your Calmo kit has shipped. Delivery usually takes 7–12 working days, free and tracked.</p>
<table role="presentation" width="100%" style="background:#f7f3eb;border-radius:10px;font-size:14px" cellpadding="12"><tr><td>
<b>Order number:</b> ${esc(o.order)}<br>
<b>Tracking number:</b> ${esc(o.trackingNumber)}
</td></tr></table>
${button(track, 'Track your parcel')}
<p style="font-size:14px;line-height:1.55;margin:0"><b>While you wait:</b> start a little pile of favourite drawings, photos and notes. Printed photos work best on ordinary photo paper or thin card.</p>`),
  };
}

export function deliveredEmail(o) {
  const first = (o.name || '').split(' ')[0];
  return {
    subject: `Your Calmo kit has arrived (${o.order})`,
    html: layout(`Delivered${first ? ', ' + esc(first) : ''}!`, `
<p style="margin:0 0 14px;font-size:15px;line-height:1.55">The carrier has marked your Calmo kit as delivered.</p>
${button(trackLink(o.order), 'Track your order')}
<p style="font-size:14px;line-height:1.55;margin:0">Once you’ve tried it, we’d love an honest review. Reply and tell us what worked well and what we could improve.</p>
<p style="font-size:14px;line-height:1.55">If your parcel hasn’t arrived, reply to this email so we can help.</p>`),
  };
}
