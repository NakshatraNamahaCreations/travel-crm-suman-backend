import { GstInvoice } from '../models/GstInvoice.js';
import { OrgProfile } from '../models/OrgProfile.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ok, created } from '../utils/apiResponse.js';
import { gstInvoiceHtml } from '../pdf/gstInvoiceHtml.js';
import { htmlToPdf } from '../pdf/renderPdf.js';
import { docFileName } from '../utils/docFileName.js';
import { Query } from '../models/Query.js';
import { autoSendTemplate } from '../utils/autoWhatsapp.js';
import { logActivity } from './activity.controller.js';

const POPULATE = [
  { path: 'createdBy', select: 'name' },
  { path: 'query', select: 'queryNumber referenceId guest' },
];

// GET /api/gst-invoices?query=<id>&installment=<id>
export const listGstInvoices = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.query.query) filter.query = req.query.query;
  if (req.query.installment) filter.installment = req.query.installment;
  if (!filter.query && !filter.installment) throw ApiError.badRequest('query or installment id is required');
  const items = await GstInvoice.find(filter).populate(POPULATE).sort('-createdAt');
  return ok(res, items);
});

// POST /api/gst-invoices
export const createGstInvoice = asyncHandler(async (req, res) => {
  const doc = await GstInvoice.create({ ...req.body, createdBy: req.user._id });
  const item = await GstInvoice.findById(doc._id).populate(POPULATE);
  // Send the guest their tax invoice with a link they can open. Total by design: an invoice
  // that was raised stays raised whatever WhatsApp does.
  try {
    if (doc.query) {
      const query = await Query.findById(doc.query).populate('destinations', 'name').lean();
      if (query) {
        await autoSendTemplate('gst_invoice', {
          query,
          // The mongoose document, not a lean copy: minting the share link writes to it.
          context: { invoice: doc },
          onLog: (text) => logActivity(doc.query, req.user?._id, text, 'note'),
        });
      }
    }
  } catch { /* never fails the invoice */ }
  return created(res, item);
});

// PATCH /api/gst-invoices/:id
export const updateGstInvoice = asyncHandler(async (req, res) => {
  const doc = await GstInvoice.findById(req.params.id);
  if (!doc) throw ApiError.notFound('GST invoice not found');
  const { query, installment, invoiceNumber, createdBy, ...patch } = req.body; // immutable fields
  Object.assign(doc, patch);
  await doc.save();
  const item = await GstInvoice.findById(doc._id).populate(POPULATE);
  return ok(res, item);
});

// DELETE /api/gst-invoices/:id
export const deleteGstInvoice = asyncHandler(async (req, res) => {
  const doc = await GstInvoice.findByIdAndDelete(req.params.id);
  if (!doc) throw ApiError.notFound('GST invoice not found');
  return ok(res, { id: req.params.id });
});

// Builds the GST invoice PDF. Shared by the authenticated route below and
// the public (tokenised) share link.
export async function buildGstInvoicePdf(id, orgId, { htmlOnly = false } = {}) {
  const doc = await GstInvoice.findById(id).populate(POPULATE);
  if (!doc) throw ApiError.notFound('GST invoice not found');
  const org = await OrgProfile.getFor(orgId).catch(() => null);
  const html = gstInvoiceHtml(doc.toObject(), org?.toObject());
  const filename = docFileName(doc.query, 'GST-Invoice', doc.invoiceNumber);
  if (htmlOnly) return { html, filename };
  const pdf = await htmlToPdf(html);
  return { pdf, filename };
}

// GET /api/gst-invoices/:id/pdf — server-rendered PDF (inline)
// `?format=html` returns the document itself (the browser prints it when no PDF can be made).
export const gstInvoicePdf = asyncHandler(async (req, res) => {
  if (req.query.format === 'html') {
    const { html, filename } = await buildGstInvoicePdf(req.params.id, req.organizationId, { htmlOnly: true });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    return res.send(html);
  }
  const { pdf, filename } = await buildGstInvoicePdf(req.params.id, req.organizationId);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
  return res.send(pdf);
});
