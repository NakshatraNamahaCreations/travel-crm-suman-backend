// Sending a template to the guest by itself, at the point in the trip the template is for.
//
// Before this, only the enquiry acknowledgement went out on its own; every other template in
// the catalogue — quotation sent, payment request, receipt, invoice, confirmation, travel
// documents — existed in the editor but was only ever delivered if an agent remembered to open
// the trip and press Send. The copy was written and approved, and the guest never saw it.
//
// Two rules hold throughout:
//
//  * Never fail the action that triggered it. Recording a payment must not 500 because
//    WhatsApp was unreachable; every outcome comes back as `{ sent: false, reason }`.
//  * Never send a half-filled message. A template with an unresolved placeholder is reported,
//    not delivered with a hole where the amount should be.

import { WhatsappTemplate } from '../models/WhatsappTemplate.js';
import { DEFAULT_WHATSAPP_TEMPLATES } from '../config/whatsappTemplates.js';
import { sendWhatsAppTemplate, whatsappEnabled } from './whatsapp.js';
import { buildBodyValues, guestPhone, loadOrgProfile } from './templateContext.js';
import { resolveSessionId } from '../controllers/whatsappConnection.controller.js';
import { ensureShareToken } from './shareToken.js';
import { shareUrlFor } from '../controllers/publicShare.controller.js';
import { env } from '../config/env.js';

/**
 * The template this organization uses for `key`.
 *
 * A tenant's own copy wins when it exists — including its decision to switch the template off,
 * which is why an inactive stored row returns null rather than falling through to the starter
 * catalogue. Only an organization that has never seeded the catalogue uses the default.
 */
async function templateFor(key) {
  const stored = await WhatsappTemplate.findOne({ key }).lean();
  if (stored) return stored.isActive === false ? null : stored;
  return DEFAULT_WHATSAPP_TEMPLATES.find((t) => t.key === key) || null;
}

/**
 * Customer-facing links for the documents this message refers to.
 *
 * Minting one writes a share token to the document, so it happens only for the links the
 * template actually asks for — a confirmation message should not quietly publish an invoice.
 */
export async function mintLinks(template, { quote, installment, invoice } = {}) {
  // `needs: { kind, as }` on the template is the same declaration the agent-driven modal
  // reads, so both paths mint the same link under the same name. Reusing it also means a
  // template added later needs nothing here.
  const needs = template?.needs;
  if (!needs?.kind || !needs?.as) return {};

  // 'quote' and 'voucher' are two renderings of the same Quote and share its token; `kind`
  // decides which one the link opens.
  const doc = needs.kind === 'receipt' ? installment
    : needs.kind === 'invoice' ? invoice
      : quote;
  if (!doc) return {};

  try {
    return { [needs.as]: shareUrlFor(needs.kind, await ensureShareToken(doc)) };
  } catch {
    // A link that cannot be minted leaves its placeholder unresolved, and the caller then
    // declines to send — the right outcome for a message whose purpose is to carry it.
    return {};
  }
}

/**
 * Send one template to the guest on this trip, by itself.
 *
 * @param key        which template in the catalogue (e.g. 'payment_receipt')
 * @param query      the trip, with `guest` and ideally `destinations` populated
 * @param context    { quote, booking, installment, invoice } — whatever this flow has
 * @param onLog      optional `(text) => Promise` to record the outcome on the trip
 * @returns `{ sent, reason?, ... }` — never throws
 */
export async function autoSendTemplate(key, { query, context = {}, onLog } = {}) {
  const note = async (text) => { try { await onLog?.(text); } catch { /* logging must not fail the send */ } };

  // A message that quietly never goes is the failure an agent discovers from the guest, so a
  // skip the company can act on is written to the trip. The two that are a standing choice —
  // the whole integration being off, or this template switched off — stay quiet, or every trip
  // on an unconfigured deployment would collect the same note over and over.
  if (!whatsappEnabled()) return { sent: false, reason: 'not_configured' };
  if (!query) return { sent: false, reason: 'no_trip' };

  const template = await templateFor(key);
  if (!template) return { sent: false, reason: 'no_template' };

  const phone = guestPhone(query);
  if (!phone) {
    await note(`WhatsApp "${template.name}" not sent — this guest has no phone number`);
    return { sent: false, reason: 'no_phone' };
  }

  // This organization's own linked handset. Reported rather than substituted when none is
  // linked: messaging a guest from another company's number would be worse than silence.
  const sessionId = env.whatsapp.provider === 'openwa' ? await resolveSessionId() : undefined;
  if (env.whatsapp.provider === 'openwa' && !sessionId) {
    await note(`WhatsApp "${template.name}" not sent — no WhatsApp number is linked for this company`);
    return { sent: false, reason: 'not_linked' };
  }

  const org = await loadOrgProfile();
  const links = await mintLinks(template, context);
  const { bodyValues, unresolved } = buildBodyValues(template, { query, org, ...context, links });
  if (unresolved.length) {
    await note(`WhatsApp "${template.name}" not sent — nothing to fill ${unresolved.join(', ')}`);
    return { sent: false, reason: 'unresolved', unresolved };
  }

  try {
    const result = await sendWhatsAppTemplate({
      phone,
      name: [query.guest?.salutation, query.guest?.name].filter(Boolean).join(' ') || 'Guest',
      templateName: template.name,
      bodyValues,
      // The OpenWA transport sends finished text; Gallabox ignores this and uses the copy
      // approved on its side.
      body: template.body,
      sessionId,
    });
    await note(`sent WhatsApp template "${template.name}" automatically`);
    return { sent: true, ...result };
  } catch (err) {
    // Recorded on the trip: a message that silently never went is the failure an agent would
    // otherwise hear about from the guest.
    await note(`automatic WhatsApp "${template.name}" failed: ${err.message}`);
    return { sent: false, reason: 'send_failed', error: err.message };
  }
}
