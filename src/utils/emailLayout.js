// The shell every transactional email the app sends is built from.
//
// It lives apart from the messages themselves so that a new one — an invite, a welcome, a
// reset — cannot quietly drift into looking like it came from somewhere else. Inline styles
// throughout: email clients strip <style> blocks, and a <head> is not ours to control here.

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

/** One label/value line in the details box. `muted` is for a value that is a note, not data. */
export const row = (label, value, { muted = false } = {}) => `
  <tr>
    <td style="padding:7px 14px 7px 0;color:#64748b;font-size:13px;white-space:nowrap">${esc(label)}</td>
    <td style="padding:7px 0;color:${muted ? '#475569' : '#0f172a'};font-size:14px;font-weight:${muted ? '400' : '600'}">${esc(value)}</td>
  </tr>`;

/**
 * Wrap a message in the standard shell.
 *
 * @param heading  the one-line headline
 * @param intro    the sentence under it (already escaped — callers build it from parts)
 * @param rows     the details box, built from row() above
 * @param ctaUrl   where the button goes
 * @param ctaLabel what the button says
 * @param warning  an amber block under the button, for something the reader must act on
 * @param outro    the closing paragraph (already escaped)
 */
export function shell({ heading, intro, rows, ctaUrl, ctaLabel = 'Sign in', warning, outro }) {
  return `
  <div style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;max-width:560px;margin:0 auto;color:#0f172a">
    <h2 style="margin:0 0 6px;font-size:21px">${esc(heading)}</h2>
    <p style="margin:0 0 20px;color:#475569;font-size:14px;line-height:22px">${intro}</p>

    <div style="border:1px solid #e2e8f0;border-radius:12px;padding:16px 18px;background:#f8fafc">
      <table style="border-collapse:collapse;margin:0">${rows}</table>
    </div>

    ${ctaUrl ? `
    <p style="margin:22px 0">
      <a href="${esc(ctaUrl)}" style="display:inline-block;background:#1566d6;color:#fff;text-decoration:none;padding:11px 22px;border-radius:10px;font-size:14px;font-weight:600">
        ${esc(ctaLabel)}
      </a>
    </p>` : ''}

    ${warning ? `
    <p style="margin:0 0 18px;padding:11px 14px;border-radius:10px;background:#fff7ed;border:1px solid #fed7aa;color:#9a3412;font-size:13px;line-height:20px">
      ${warning}
    </p>` : ''}

    ${outro ? `<p style="margin:0 0 6px;color:#475569;font-size:14px;line-height:22px">${outro}</p>` : ''}
    <p style="margin:18px 0 0;color:#94a3b8;font-size:12px">
      If you were not expecting this email, you can ignore it.
    </p>
  </div>`;
}

/** Where a tenant user signs in. */
export const loginUrl = (env) => `${String(env.clientUrl || '').replace(/\/+$/, '')}/login`;
