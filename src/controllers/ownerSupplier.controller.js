import mongoose from 'mongoose';
import { Supplier, SUPPLIER_STATUSES, SUPPLIER_TYPES } from '../models/Supplier.js';
import { SupplierHotel } from '../models/SupplierHotel.js';
import { SupplierVehicle } from '../models/SupplierVehicle.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ok, paginate } from '../utils/apiResponse.js';
import { sendSupplierApprovedEmail, sendSupplierRejectedEmail } from '../utils/supplierEmail.js';

// Platform owner: review, approve, reject and block Supplier Marketplace suppliers.
// Suppliers are platform-level (no tenantPlugin), and these run outside any tenant context.

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// GET /api/owner/suppliers?status=&type=&search=&page=&limit=
export const listSuppliers = asyncHandler(async (req, res) => {
  const status = String(req.query.status || '');
  const type = String(req.query.type || '');
  const search = String(req.query.search || '').trim().slice(0, 100);

  const filter = {};
  if (SUPPLIER_STATUSES.includes(status)) filter.status = status;
  if (SUPPLIER_TYPES.includes(type)) filter.type = type;
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ businessName: rx }, { contactName: rx }, { email: rx }, { phone: rx }, { city: rx }, { gstin: rx }];
  }

  // Tab counts ignore the status filter, so every tab shows its own number.
  const countFilter = { ...filter };
  delete countFilter.status;

  const [total, rows, byStatus] = await Promise.all([
    Supplier.countDocuments(filter),
    (async () => {
      const meta = paginate(req.query, 0);
      return Supplier.find(filter)
        .select('type transportKinds businessName contactName phone email city state status createdAt approvedAt bankUpdatedAt')
        .sort({ createdAt: -1 })
        .skip(meta.skip)
        .limit(meta.limit)
        .lean();
    })(),
    Supplier.aggregate([{ $match: countFilter }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
  ]);

  const counts = Object.fromEntries(SUPPLIER_STATUSES.map((s) => [s, 0]));
  for (const r of byStatus) counts[r._id] = r.n;
  counts.all = SUPPLIER_STATUSES.reduce((n, s) => n + counts[s], 0);

  const meta = paginate(req.query, total);
  delete meta.skip;
  return ok(res, { suppliers: rows, counts }, meta);
});

const loadSupplier = async (id) => {
  if (!mongoose.isValidObjectId(id)) throw ApiError.notFound('Supplier not found');
  const s = await Supplier.findById(id);
  if (!s) throw ApiError.notFound('Supplier not found');
  return s;
};

// GET /api/owner/suppliers/:id — full details, document links and their listings.
export const getSupplier = asyncHandler(async (req, res) => {
  const s = await loadSupplier(req.params.id);
  const [hotels, vehicles] = await Promise.all([
    SupplierHotel.find({ supplier: s._id }).select('name city state starRating status rooms.name rooms.totalRooms rooms.basePrice createdAt').sort({ createdAt: -1 }).lean(),
    SupplierVehicle.find({ supplier: s._id }).select('vehicleType model registrationNumber seats ac status pricing baseCity createdAt').sort({ createdAt: -1 }).lean(),
  ]);
  await s.populate('statusHistory.by', 'name email');
  return ok(res, { supplier: s, hotels, vehicles });
});

/** Keep listings' copy of "supplier may be booked" in step with the supplier's status. */
const syncListings = (supplierId, approved) => Promise.all([
  SupplierHotel.updateMany({ supplier: supplierId }, { $set: { supplierApproved: approved } }),
  SupplierVehicle.updateMany({ supplier: supplierId }, { $set: { supplierApproved: approved } }),
]);

async function changeStatus(req, s, status, reason) {
  s.status = status;
  s.statusHistory.push({ status, reason: reason || undefined, by: req.user._id, at: new Date() });
  await s.save();
  await syncListings(s._id, status === 'approved');
}

// POST /api/owner/suppliers/:id/approve
export const approveSupplier = asyncHandler(async (req, res) => {
  const s = await loadSupplier(req.params.id);
  if (!['pending', 'rejected'].includes(s.status)) {
    throw ApiError.badRequest(s.status === 'blocked' ? 'This supplier is blocked — use Unblock instead' : 'This supplier is already approved');
  }
  s.rejectionReason = undefined;
  s.approvedAt = new Date();
  s.approvedBy = req.user._id;
  await changeStatus(req, s, 'approved');
  const email = await sendSupplierApprovedEmail(s);
  return ok(res, { supplier: s, email });
});

// POST /api/owner/suppliers/:id/reject { reason }
export const rejectSupplier = asyncHandler(async (req, res) => {
  const s = await loadSupplier(req.params.id);
  if (s.status !== 'pending') {
    throw ApiError.badRequest('Only a pending application can be rejected — block an approved supplier instead');
  }
  s.rejectionReason = req.body.reason;
  await changeStatus(req, s, 'rejected', req.body.reason);
  const email = await sendSupplierRejectedEmail(s, req.body.reason);
  return ok(res, { supplier: s, email });
});

// POST /api/owner/suppliers/:id/block { reason }
export const blockSupplier = asyncHandler(async (req, res) => {
  const s = await loadSupplier(req.params.id);
  if (s.status === 'blocked') throw ApiError.badRequest('This supplier is already blocked');
  s.blockReason = req.body.reason || undefined;
  await changeStatus(req, s, 'blocked', req.body.reason);
  return ok(res, { supplier: s });
});

// POST /api/owner/suppliers/:id/unblock — back to approved, or to pending if never approved.
export const unblockSupplier = asyncHandler(async (req, res) => {
  const s = await loadSupplier(req.params.id);
  if (s.status !== 'blocked') throw ApiError.badRequest('This supplier is not blocked');
  s.blockReason = undefined;
  await changeStatus(req, s, s.approvedAt ? 'approved' : 'pending', 'Unblocked');
  return ok(res, { supplier: s });
});

// GET /api/owner/suppliers/listings?kind=hotel|vehicle&status=&search=&page=&limit=
// Every hotel and vehicle that suppliers have added, across all suppliers, for the owner's
// "Hotels & Transport" view and the Overview panel. `summary` counts ignore the filters.
export const listListings = asyncHandler(async (req, res) => {
  const kind = req.query.kind === 'vehicle' ? 'vehicle' : 'hotel';
  const status = String(req.query.status || '');
  const search = String(req.query.search || '').trim().slice(0, 100);
  const Model = kind === 'vehicle' ? SupplierVehicle : SupplierHotel;

  const filter = {};
  if (['draft', 'active', 'inactive'].includes(status)) filter.status = status;
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    const suppliers = await Supplier.find({ $or: [{ businessName: rx }, { contactName: rx }] }).select('_id').limit(200).lean();
    const ids = suppliers.map((s) => s._id);
    filter.$or = kind === 'vehicle'
      ? [{ model: rx }, { registrationNumber: rx }, { baseCity: rx }, { citiesCovered: rx }, { supplier: { $in: ids } }]
      : [{ name: rx }, { city: rx }, { state: rx }, { supplier: { $in: ids } }];
  }

  const select = kind === 'vehicle'
    ? 'supplier supplierApproved vehicleType model registrationNumber seats ac driverName driverPhone pricing routes baseCity citiesCovered photos status createdAt updatedAt'
    : 'supplier supplierApproved name starRating address city state photos amenities checkInTime checkOutTime childEbAge paymentPreference rooms status createdAt updatedAt';

  const meta0 = paginate(req.query, 0);
  const statusCounts = (M) => M.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]);
  const [total, rows, hotelCounts, vehicleCounts, roomSum] = await Promise.all([
    Model.countDocuments(filter),
    Model.find(filter).select(select).populate('supplier', 'businessName contactName phone email status')
      .sort({ updatedAt: -1 }).skip(meta0.skip).limit(meta0.limit).lean(),
    statusCounts(SupplierHotel),
    statusCounts(SupplierVehicle),
    SupplierHotel.aggregate([{ $unwind: '$rooms' }, { $group: { _id: null, types: { $sum: 1 }, rooms: { $sum: '$rooms.totalRooms' } } }]),
  ]);

  const tally = (rowsIn) => {
    const c = { total: 0, draft: 0, active: 0, inactive: 0 };
    for (const r of rowsIn) { c[r._id] = r.n; c.total += r.n; }
    return c;
  };
  const summary = {
    hotels: tally(hotelCounts),
    vehicles: tally(vehicleCounts),
    roomTypes: roomSum[0]?.types || 0,
    rooms: roomSum[0]?.rooms || 0,
  };

  const meta = paginate(req.query, total);
  delete meta.skip;
  return ok(res, { kind, listings: rows, summary }, meta);
});
