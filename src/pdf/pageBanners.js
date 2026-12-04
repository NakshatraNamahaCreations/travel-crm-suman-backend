/**
 * The company's header and footer images (Settings › Company profile) on every page of a
 * quotation.
 *
 * They are drawn by Chrome's own page header and footer, not placed in the document: those are
 * printed at the top and bottom of every physical page, including a page that a long section
 * runs on to, which content inside the document cannot do. The layout says what goes there by
 * carrying <template id="pdf-header"> / <template id="pdf-footer">; htmlToPdf reads them.
 *
 * Full-bleed covers keep their artwork: their @page rule has no margin, so there is no room
 * for a header or footer on them.
 */

const PAGE_W_MM = 210;
const HEADER_MM = { min: 12, max: 48, fallback: 28 };
const FOOTER_MM = { min: 8, max: 40, fallback: 20 };
const GAP_MM = 5; // between the banner and the page's text

/** Pixel size of an image held as a data: URI, or null when it cannot be read. */
export function imageSize(src) {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(String(src || ''));
  if (!m) return null;
  const mime = m[1].toLowerCase();
  let buf;
  try {
    buf = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'utf8');
  } catch {
    return null;
  }
  const ok = (w, h) => (w > 0 && h > 0 ? { w, h } : null);
  try {
    if (mime.includes('svg')) {
      const s = buf.toString('utf8', 0, Math.min(buf.length, 4000));
      const tag = /<svg[^>]*>/i.exec(s)?.[0] || '';
      const num = (re) => Number(/^([\d.]+)/.exec(re.exec(tag)?.[1] || '')?.[1]);
      const vb = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(tag);
      return ok(num(/\swidth\s*=\s*["']([^"']+)/i), num(/\sheight\s*=\s*["']([^"']+)/i)) || (vb ? ok(+vb[1], +vb[2]) : null);
    }
    if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return ok(buf.readUInt32BE(16), buf.readUInt32BE(20)); // PNG
    if (buf.length > 10 && buf.toString('ascii', 0, 3) === 'GIF') return ok(buf.readUInt16LE(6), buf.readUInt16LE(8));
    if (buf.length > 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
      const kind = buf.toString('ascii', 12, 16);
      if (kind === 'VP8X') return ok(1 + buf.readUIntLE(24, 3), 1 + buf.readUIntLE(27, 3));
      if (kind === 'VP8 ') return ok(buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff);
      if (kind === 'VP8L') {
        const b = buf.readUInt32LE(21);
        return ok((b & 0x3fff) + 1, ((b >> 14) & 0x3fff) + 1);
      }
    }
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) { // JPEG: find the frame header
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i += 1; continue; }
        const marker = buf[i + 1];
        const len = buf.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return ok(buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5));
        }
        i += 2 + len;
      }
    }
  } catch {
    return null;
  }
  return null;
}

const isImage = (s) => /^(data:image\/|https?:\/\/)/i.test(String(s || '').trim());

/** Height in mm the image takes when it spans the full page width. */
function heightMm(src, { min, max, fallback }) {
  const size = imageSize(src);
  const mm = size ? (PAGE_W_MM * size.h) / size.w : fallback;
  return Math.round(Math.min(max, Math.max(min, mm)) * 10) / 10;
}

// Inline styles only: Chrome renders the header and footer as separate little documents that
// see none of the page's CSS. Its own wrapper has side padding, cancelled here so the image
// runs edge to edge.
const band = (src, mm, where) => `<style>html,body{-webkit-print-color-adjust:exact;print-color-adjust:exact}#header,#footer{padding:0!important;margin:0!important}</style>`
  + `<div style="width:${PAGE_W_MM}mm;height:${mm}mm;margin:0;padding:0;${where === 'top' ? '' : 'margin-top:auto;'}`
  + `-webkit-print-color-adjust:exact;print-color-adjust:exact;font-size:0;line-height:0">`
  + `<img src="${src}" style="display:block;width:${PAGE_W_MM}mm;height:${mm}mm;object-fit:contain;object-position:center ${where}"></div>`;

/** The company's banners, sized for the page; null when it has none. */
export function pageBanners(org) {
  const images = org?.images || {};
  const header = isImage(images.headerBanner) ? String(images.headerBanner).trim() : '';
  const footer = isImage(images.footerBanner) ? String(images.footerBanner).trim() : '';
  if (!header && !footer) return null;
  return {
    header: header ? { src: header, mm: heightMm(header, HEADER_MM) } : null,
    footer: footer ? { src: footer, mm: heightMm(footer, FOOTER_MM) } : null,
  };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/**
 * Put the banners on the document: Chrome header/footer templates for the PDF, room for them
 * in the page margins, the layout's own running header/footer stood down where a banner
 * replaces it, and the banners at the top and bottom of the on-screen preview.
 *
 * hideHeader / hideFooter: the layout's own running header / footer, hidden where a banner
 * replaces it. coverFirst: page 1 is a full-bleed cover the banners stay off.
 */
export function applyPageBanners(html, org, { hideHeader = [], hideFooter = [], extraCss, coverFirst = false } = {}) {
  const b = pageBanners(org);
  if (!b) return html;
  const templates = [
    b.header ? `<template id="pdf-header"${coverFirst ? ' data-skip-first' : ''}>${band(esc(b.header.src), b.header.mm, 'top')}</template>` : '',
    b.footer ? `<template id="pdf-footer"${coverFirst ? ' data-skip-first' : ''}>${band(esc(b.footer.src), b.footer.mm, 'bottom')}</template>` : '',
  ].join('');

  const css = [];
  // Room for the banners in every page's top / bottom margin, over the layout's own. A
  // full-bleed cover (the layouts' named "cover" page) keeps no margin at all, so the banners
  // have nowhere to print there and the cover artwork stays whole.
  const top = b.header ? b.header.mm + GAP_MM : 0;
  const bottom = b.footer ? b.footer.mm + GAP_MM : 0;
  css.push(`@page { ${top ? `margin-top: ${top.toFixed(1)}mm !important;` : ''} ${bottom ? `margin-bottom: ${bottom.toFixed(1)}mm !important;` : ''} }`);
  css.push('@page cover { margin: 0 !important; }');
  // What is left of the A4 height between the banners, for layouts that size a page to fill it.
  if (extraCss) css.push(extraCss({ availMm: 297 - (top || 12) - (bottom || 12) }));
  if (b.header && hideHeader.length) css.push(`${hideHeader.join(', ')} { display: none !important; }`);
  if (b.footer && hideFooter.length) css.push(`${hideFooter.join(', ')} { display: none !important; }`);
  // The Layout preview is the HTML on screen, where Chrome's header/footer do not exist.
  css.push(`.scr-banner { display: none; }
@media screen {
  .scr-banner { display: block; width: 100%; max-width: 850px; margin: 0 auto 14px; }
  .scr-banner img { display: block; width: 100%; height: auto; }
  .scr-banner.bottom { margin: 14px auto 0; }
}`);

  const topImg = b.header ? `<div class="scr-banner top"><img src="${esc(b.header.src)}" alt=""></div>` : '';
  const bottomImg = b.footer ? `<div class="scr-banner bottom"><img src="${esc(b.footer.src)}" alt=""></div>` : '';

  let out = html.replace(/<\/head>/i, `<style id="page-banners">${css.join('\n')}</style></head>`);
  out = out.replace(/<body([^>]*)>/i, `<body$1>${templates}${topImg}`);
  out = out.replace(/<\/body>/i, `${bottomImg}</body>`);
  return out;
}
