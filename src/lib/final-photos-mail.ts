import { repo } from '@/lib/data';
import { logEntry } from '@/lib/data/logic';
import { recipientOf } from '@/lib/data/customer-updates-logic';
import { esc, firstNameOf, mButton, mMuted, mailShell, mp, textFooter } from '@/lib/data/mail-layout';
import { buildPhotoAttachments, type ChosenPhoto } from '@/lib/customer-updates';
import { photoSlotsOf, photosBySlot } from '@/lib/final-photos';
import { mailConfigured, sendMail } from '@/lib/mail';
import { baseUrl } from '@/lib/base-url';
import { CONTACT_EMAIL } from '@/lib/constants';

/**
 * The two emails around the finished photos. SERVER ONLY. Best effort, like
 * every mail here: they report what happened and never throw, because the
 * photos are already submitted (or the answer already saved) before they run.
 *
 * TO THE CUSTOMER — the one email in this app that goes out without Keenan
 * pressing Send (his call, 2026-12-10): the photos, and one button to their
 * order sheet where they approve or say something looks wrong. No price, no
 * payment ask (he sends that himself), no delivery date.
 */

function photoGrid(photos: Array<{ cid: string; name: string }>): string {
  if (!photos.length) return '';
  const cell = (p: { cid: string; name: string }) =>
    `<td width="300" valign="top" style="padding:0 0 14px;"><img src="cid:${p.cid}" width="300" alt="${esc(p.name)}" style="width:100%;max-width:300px;height:auto;border-radius:8px;border:0;display:block;"><p style="margin:6px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#6b6b6b;">${esc(p.name)}</p></td>`;
  const rows: string[] = [];
  for (let n = 0; n < photos.length; n += 2) rows.push(`<tr>${photos.slice(n, n + 2).map(cell).join('')}</tr>`);
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0;"><tbody>${rows.join('')}</tbody></table>`;
}

export type CustomerMailResult = { sent: true; to: string; skipped: number } | { sent: false; reason: string };

export async function sendFinalPhotosToCustomer(orderId: string): Promise<CustomerMailResult> {
  try {
    const bundle = await repo.getOrder(orderId);
    if (!bundle) return { sent: false, reason: 'Order not found.' };
    const { order, assets } = bundle;
    const to = recipientOf(order);
    if (!to) return { sent: false, reason: 'There is no customer email on this order.' };
    if (!mailConfigured()) return { sent: false, reason: 'Email is not set up on the server.' };

    const have = photosBySlot(assets);
    const chosen: ChosenPhoto[] = photoSlotsOf(order)
      .flatMap((s) => (have.has(s.key) ? [{ slot: s, asset: have.get(s.key)! }] : []))
      .slice(0, 12)
      .map(({ slot, asset }, n) => ({ cid: `photo-${n + 1}`, name: slot.label, asset }));
    const built = await buildPhotoAttachments(orderId, chosen);

    const link = `${await baseUrl()}/share/${order.shareToken}#finished`;
    const team = order.teamName || 'your team';
    const first = firstNameOf(order.contactFirstName ?? '');
    const subject = `${team}: your jerseys are finished. Take a look`;
    const lead = `Production on ${team} is finished. Here are photos of the finished gear.`;
    const ask = 'Have a look and let us know they look right. Once you approve them, they get packed up and shipped.';
    const wrong = 'If anything looks off, tell us on the same page before they ship.';
    const more = built.skipped > 0 ? 'Some photos were too large to include here. They are all on your order sheet.' : '';
    const html = mailShell({
      subject,
      preheader: 'Photos of your finished jerseys. Approve them so we can ship.',
      hero: false,
      body: [
        mp(`Hey ${esc(first)},`),
        mp(esc(lead), 'margin-top:14px;'),
        photoGrid(built.photos),
        mp(esc(ask)),
        mButton(link, 'See the photos and approve'),
        mMuted(esc([wrong, more].filter(Boolean).join(' '))),
      ].join(''),
    });
    const text = [`Hey ${first},`, '', lead, ask, '', `See the photos and approve: ${link}`, '', wrong, more, '', ...textFooter()].filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');
    const r = await sendMail({ to, subject, text, html, attachments: built.attachments });
    if (!r.sent) return { sent: false, reason: r.reason };
    await repo.appendLog([
      logEntry({ orderId, action: 'customer_emailed', summary: `Finished photos sent to ${to} for approval (${built.photos.length} photo${built.photos.length === 1 ? '' : 's'})`, actorEmail: '', actorName: 'Automatic' }),
    ]);
    return { sent: true, to, skipped: built.skipped };
  } catch (e) {
    console.error(`[final-photos] customer email failed for ${orderId}: ${(e as Error).message}`);
    return { sent: false, reason: (e as Error).message };
  }
}

/** To Keenan: photos went out, or the customer answered. */
export async function notifyKeenanFinalPhotos(orderId: string, teamName: string, line: string, detail = ''): Promise<void> {
  try {
    const to = process.env.NOTES_EMAIL?.trim() || CONTACT_EMAIL;
    const link = `${await baseUrl()}/orders/${orderId}#factory`;
    const subject = `${teamName || 'An order'}: ${line}`;
    const text = `${line}\n${detail ? `\n${detail}\n` : ''}\nOpen the order: ${link}\n`;
    const html = `<p><b>${esc(teamName || 'An order')}</b>: ${esc(line)}</p>${detail ? `<blockquote style="border-left:3px solid #f5b400;margin:0;padding:4px 12px">${esc(detail)}</blockquote>` : ''}<p><a href="${link}">Open the order</a></p>`;
    const r = await sendMail({ to, subject, text, html });
    if (!r.sent) console.log(`[final-photos] alert not sent for ${orderId}: ${r.reason}`);
  } catch (e) {
    console.error(`[final-photos] alert failed for ${orderId}: ${(e as Error).message}`);
  }
}
