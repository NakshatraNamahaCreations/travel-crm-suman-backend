import { Supplier } from '../models/Supplier.js';
import { SupplierHotel } from '../models/SupplierHotel.js';
import { SupplierVehicle } from '../models/SupplierVehicle.js';
import { searchableListing } from '../utils/supplierInventory.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ok, paginate } from '../utils/apiResponse.js';

// Supplier Marketplace, as every company's CRM sees it: read-only lists of LIVE hotels and
// vehicles from APPROVED suppliers. The listings are platform-level (no tenantPlugin), so the
// same list shows in every company. Only the supplier's business name and contact details go
// out here — never bank details, PAN, GSTIN or documents.

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SUPPLIER_PUBLIC = 'businessName contactName phone email city state';

async function supplierIdsMatching(rx) {
  const rows = await Supplier.find({ status: 'approved', $or: [{ businessName: rx }, { contactName: rx }] })
    .select('_id').limit(200).lean();
  return rows.map((s) => s._id);
}

// Drop room types the supplier hid, and anything internal to the supplier.
const publicHotel = (h) => ({ ...h, rooms: (h.rooms || []).filter((r) => r.status !== 'inactive') });

// GET /api/marketplace/hotels?search=&city=&page=&limit=
export const marketHotels = asyncHandler(async (req, res) => {
  const search = String(req.query.search || '').trim().slice(0, 100);
  const city = String(req.query.city || '').trim().slice(0, 80);
  const filter = { ...searchableListing };
  if (city) filter.city = new RegExp(`^${escapeRegex(city)}`, 'i');
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: rx }, { city: rx }, { state: rx }, { supplier: { $in: await supplierIdsMatching(rx) } }];
  }
  const meta0 = paginate(req.query, 0);
  const [total, rows, cities] = await Promise.all([
    SupplierHotel.countDocuments(filter),
    SupplierHotel.find(filter)
      .select('supplier name starRating address city state pincode location description photos amenities checkInTime checkOutTime childEbAge paymentPreference cancellation terms rooms updatedAt')
      .populate('supplier', SUPPLIER_PUBLIC)
      .sort({ city: 1, name: 1 }).skip(meta0.skip).limit(meta0.limit).lean(),
    SupplierHotel.distinct('city', searchableListing),
  ]);
  const meta = paginate(req.query, total);
  delete meta.skip;
  return ok(res, { hotels: rows.map(publicHotel), cities: cities.filter(Boolean).sort() }, meta);
});

// GET /api/marketplace/vehicles?search=&city=&page=&limit=
export const marketVehicles = asyncHandler(async (req, res) => {
  const search = String(req.query.search || '').trim().slice(0, 100);
  const city = String(req.query.city || '').trim().slice(0, 80);
  const filter = { ...searchableListing };
  const and = [];
  if (city) {
    const rx = new RegExp(`^${escapeRegex(city)}`, 'i');
    and.push({ $or: [{ baseCity: rx }, { citiesCovered: rx }] });
  }
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    and.push({ $or: [{ model: rx }, { vehicleType: rx }, { baseCity: rx }, { citiesCovered: rx }, { 'routes.from': rx }, { 'routes.to': rx }, { supplier: { $in: await supplierIdsMatching(rx) } }] });
  }
  if (and.length) filter.$and = and;
  const meta0 = paginate(req.query, 0);
  const [total, rows, base, covered] = await Promise.all([
    SupplierVehicle.countDocuments(filter),
    SupplierVehicle.find(filter)
      .select('supplier vehicleType model registrationNumber photos seats ac driverName driverPhone pricing routes baseCity citiesCovered unavailable cancellation terms updatedAt')
      .populate('supplier', SUPPLIER_PUBLIC)
      .sort({ baseCity: 1, model: 1 }).skip(meta0.skip).limit(meta0.limit).lean(),
    SupplierVehicle.distinct('baseCity', searchableListing),
    SupplierVehicle.distinct('citiesCovered', searchableListing),
  ]);
  const cities = [...new Set([...base, ...covered].filter(Boolean))].sort();
  const meta = paginate(req.query, total);
  delete meta.skip;
  return ok(res, { vehicles: rows, cities }, meta);
});
