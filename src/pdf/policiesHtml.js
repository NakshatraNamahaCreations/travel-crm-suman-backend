import { resolvePolicies } from '../utils/quotationTheme.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * The company's Terms & Policies that are marked for this document ('invoice' | 'voucher' |
 * 'quotation'), as a self-styled block for the simpler documents (tax invoice, proforma).
 * Empty string when there is nothing to print.
 */
export function policiesHtml(org, doc) {
  const sections = resolvePolicies(org, doc);
  if (!sections.length) return '';
  return `<div class="org-policies" style="margin-top:14px;padding:10px 16px;font-size:10.5px;line-height:1.5;color:#333">
  <style>.org-policies .pol{break-inside:avoid;page-break-inside:avoid;margin-bottom:8px}
  .org-policies .pol h4{margin:0 0 3px;font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.02em;color:#111}
  .org-policies .pol ul{margin:0;padding-left:16px}.org-policies .pol li{margin-bottom:2px}</style>
  ${sections.map((s) => `<div class="pol"><h4>${esc(s.heading)}</h4><ul>${s.items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul></div>`).join('')}
</div>`;
}
