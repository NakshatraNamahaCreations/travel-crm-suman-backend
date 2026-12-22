import { Supplier } from '../models/Supplier.js';
import { SupplierHotel } from '../models/SupplierHotel.js';
import { SupplierVehicle } from '../models/SupplierVehicle.js';
import { SupplierRoomAvailability } from '../models/SupplierRoomAvailability.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ok, created } from '../utils/apiResponse.js';
import { signSupplierToken } from '../middleware/supplierAuth.js';
import { dateRange, roomAvailability, MAX_RANGE_DAYS } from '../utils/supplierInventory.js';

// A signed-in supplier's own data. Every query is filtered by req.supplier._id, so one
// supplier can never read or change another's listings.

/** Hotel routes for hotel suppliers only, vehicle routes for transport suppliers only. */
export const requireSupplierType = (type) => (req, res, next) => {
  if (req.supplier?.type !== type) {
    return next(ApiError.forbidden(type === 'hotel' ? 'Only hotel suppliers can manage hotels' : 'Only transport suppliers can manage vehicles'));
  }
  next();
};

const nonEmpty = (arr) => (Array.isArray(arr) ? arr.map((s) => String(s).trim()).filter(Boolean) : arr);

// ---- dashboard & profile ----

// GET /api/supplier/dashboard
export const supplierDashboard = asyncHandler(async (req, res) => {
  const s = req.supplier;
  const counts = { hotels: 0, liveHotels: 0, roomTypes: 0, rooms: 0, vehicles: 0, liveVehicles: 0 };
  if (s.type === 'hotel') {
    const hotels = await SupplierHotel.find({ supplier: s._id }).select('status rooms.totalRooms rooms.status').lean();
    counts.hotels = hotels.length;
    counts.liveHotels = hotels.filter((h) => h.status === 'active').length;
    for (const h of hotels) {
      counts.roomTypes += h.rooms.length;
      counts.rooms += h.rooms.reduce((n, r) => n + (r.totalRooms || 0), 0);
    }
  } else {
    const vehicles = await SupplierVehicle.find({ supplier: s._id }).select('status').lean();
    counts.vehicles = vehicles.length;
    counts.liveVehicles = vehicles.filter((v) => v.status === 'active').length;
  }
  // Bookings and payouts arrive in a later part; the shape is here so the page need not change.
  return ok(res, {
    supplier: s,
    counts,
    bookings: { upcoming: [], upcomingCount: 0 },
    money: { due: 0, paid: 0 },
  });
});

// GET /api/supplier/profile
export const getSupplierProfile = asyncHandler(async (req, res) => ok(res, req.supplier));

// PATCH /api/supplier/profile — contact, address and documents.
export const updateSupplierProfile = asyncHandler(async (req, res) => {
  const s = req.supplier;
  const { documents, ...rest } = req.body;
  s.set(rest);
  if (documents) {
    if (s.type !== 'transport') delete documents.vehicleRc;
    let changed = false;
    for (const [k, v] of Object.entries(documents)) {
      if (v === undefined || (s.documents?.[k] || '') === (v || '')) continue;
      s.set(`documents.${k}`, v || undefined);
      changed = true;
    }
    if (changed) s.documentsUpdatedAt = new Date();
  }
  await s.save();
  return ok(res, s);
});

// PATCH /api/supplier/profile/bank — stamped with a date the owner sees on the supplier page.
export const updateSupplierBank = asyncHandler(async (req, res) => {
  const s = req.supplier;
  const keys = ['accountHolder', 'accountNumber', 'ifsc', 'bankName'];
  const changed = keys.some((k) => (s.bank?.[k] || '') !== (req.body[k] || ''));
  for (const k of keys) s.set(`bank.${k}`, req.body[k]);
  if (changed) s.bankUpdatedAt = new Date();
  await s.save();
  return ok(res, s);
});

// POST /api/supplier/profile/password — returns a fresh token; older ones stop working.
export const changeSupplierPassword = asyncHandler(async (req, res) => {
  const s = await Supplier.findById(req.supplier._id).select('+password');
  if (!(await s.comparePassword(req.body.currentPassword))) {
    throw ApiError.badRequest('Current password is wrong');
  }
  s.password = req.body.newPassword;
  s.passwordChangedAt = new Date();
  await s.save();
  return ok(res, { message: 'Password changed', token: signSupplierToken(s) });
});

// ---- hotels ----

const ownHotel = async (req) => {
  const hotel = await SupplierHotel.findOne({ _id: req.params.id, supplier: req.supplier._id });
  if (!hotel) throw ApiError.notFound('Hotel not found');
  return hotel;
};

const cleanHotel = (body) => {
  if (body.amenities) body.amenities = nonEmpty(body.amenities);
  if (body.photos) body.photos = nonEmpty(body.photos);
  return body;
};

function assertHotelCanGoLive(hotel) {
  if (hotel.status === 'active' && !hotel.rooms.some((r) => r.status !== 'inactive')) {
    throw ApiError.badRequest('Add at least one room type before making this hotel live');
  }
}

// GET /api/supplier/hotels
export const listSupplierHotels = asyncHandler(async (req, res) => {
  const hotels = await SupplierHotel.find({ supplier: req.supplier._id }).sort({ createdAt: -1 }).lean();
  return ok(res, hotels);
});

// POST /api/supplier/hotels
export const createSupplierHotel = asyncHandler(async (req, res) => {
  const hotel = new SupplierHotel({
    ...cleanHotel(req.body),
    status: 'draft', // no rooms yet, so it cannot be live
    supplier: req.supplier._id,
    supplierApproved: req.supplier.status === 'approved',
  });
  await hotel.save();
  return created(res, hotel);
});

// GET /api/supplier/hotels/:id
export const getSupplierHotel = asyncHandler(async (req, res) => ok(res, await ownHotel(req)));

// PATCH /api/supplier/hotels/:id
export const updateSupplierHotel = asyncHandler(async (req, res) => {
  const hotel = await ownHotel(req);
  hotel.set(cleanHotel(req.body));
  assertHotelCanGoLive(hotel);
  await hotel.save();
  return ok(res, hotel);
});

// PATCH /api/supplier/hotels/:id/status — draft / active (live) / inactive (hidden)
export const setSupplierHotelStatus = asyncHandler(async (req, res) => {
  const hotel = await ownHotel(req);
  hotel.status = req.body.status;
  assertHotelCanGoLive(hotel);
  await hotel.save();
  return ok(res, hotel);
});

// DELETE /api/supplier/hotels/:id
export const deleteSupplierHotel = asyncHandler(async (req, res) => {
  const hotel = await ownHotel(req);
  await SupplierRoomAvailability.deleteMany({ hotel: hotel._id });
  await hotel.deleteOne();
  return ok(res, { deleted: true });
});

// ---- room types ----

const cleanRoom = (body) => {
  if (body.photos) body.photos = nonEmpty(body.photos);
  return body;
};

const ownRoom = (hotel, roomId) => {
  const room = hotel.rooms.id(roomId);
  if (!room) throw ApiError.notFound('Room type not found');
  return room;
};

// POST /api/supplier/hotels/:id/rooms
export const addSupplierRoom = asyncHandler(async (req, res) => {
  const hotel = await ownHotel(req);
  hotel.rooms.push(cleanRoom(req.body));
  await hotel.save();
  return created(res, hotel);
});

// PATCH /api/supplier/hotels/:id/rooms/:roomId
export const updateSupplierRoom = asyncHandler(async (req, res) => {
  const hotel = await ownHotel(req);
  const room = ownRoom(hotel, req.params.roomId);
  const body = cleanRoom(req.body);
  // Seasons are replaced as a whole list.
  room.set(body);
  assertHotelCanGoLive(hotel);
  await hotel.save();
  return ok(res, hotel);
});

// DELETE /api/supplier/hotels/:id/rooms/:roomId
export const deleteSupplierRoom = asyncHandler(async (req, res) => {
  const hotel = await ownHotel(req);
  const room = ownRoom(hotel, req.params.roomId);
  room.deleteOne();
  if (hotel.status === 'active' && !hotel.rooms.some((r) => r.status !== 'inactive')) hotel.status = 'draft';
  await hotel.save();
  await SupplierRoomAvailability.deleteMany({ roomType: req.params.roomId });
  return ok(res, hotel);
});

// ---- availability ----

const checkRange = (from, to) => {
  const dates = dateRange(from, to);
  if (!dates.length) throw ApiError.badRequest('Choose a valid date range');
  if (dates.length > MAX_RANGE_DAYS) throw ApiError.badRequest(`Choose at most ${MAX_RANGE_DAYS} days at a time`);
  return dates;
};

// GET /api/supplier/hotels/:id/rooms/:roomId/availability?from=YYYY-MM-DD&to=YYYY-MM-DD
export const getRoomAvailability = asyncHandler(async (req, res) => {
  const hotel = await ownHotel(req);
  const room = ownRoom(hotel, req.params.roomId);
  const from = String(req.query.from || '');
  const to = String(req.query.to || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    throw ApiError.badRequest('from and to dates are needed (YYYY-MM-DD)');
  }
  checkRange(from, to);
  const days = await roomAvailability(room, from, to);
  return ok(res, { roomType: room._id, totalRooms: room.totalRooms, days });
});

// PUT /api/supplier/hotels/:id/rooms/:roomId/availability
// { from, to, action: 'set' | 'close' | 'open' | 'reset', freeRooms }
// Only dates that differ from the default are stored.
export const setRoomAvailability = asyncHandler(async (req, res) => {
  const hotel = await ownHotel(req);
  const room = ownRoom(hotel, req.params.roomId);
  const { from, to, action, freeRooms } = req.body;
  const dates = checkRange(from, to);
  const base = { roomType: room._id, date: { $in: dates } };

  if (action === 'reset') {
    await SupplierRoomAvailability.deleteMany(base);
  } else {
    if (action === 'set' && freeRooms > (room.totalRooms || 0)) {
      throw ApiError.badRequest(`This room type has ${room.totalRooms || 0} rooms in total — free rooms cannot be more than that`);
    }
    const $set = action === 'set' ? { freeRooms, closed: false }
      : action === 'close' ? { closed: true }
      : { closed: false };
    await SupplierRoomAvailability.bulkWrite(dates.map((date) => ({
      updateOne: {
        filter: { roomType: room._id, date },
        update: { $set, $setOnInsert: { supplier: req.supplier._id, hotel: hotel._id } },
        upsert: true,
      },
    })), { ordered: false });
    // A row that is open with no room count is the same as no row: drop it.
    await SupplierRoomAvailability.deleteMany({ ...base, closed: false, freeRooms: { $exists: false } });
  }
  const days = await roomAvailability(room, from, to);
  return ok(res, { roomType: room._id, totalRooms: room.totalRooms, days });
});

// ---- vehicles ----

const ownVehicle = async (req) => {
  const v = await SupplierVehicle.findOne({ _id: req.params.id, supplier: req.supplier._id });
  if (!v) throw ApiError.notFound('Vehicle not found');
  return v;
};

const cleanVehicle = (body) => {
  if (body.photos) body.photos = nonEmpty(body.photos);
  if (body.citiesCovered) body.citiesCovered = [...new Set(nonEmpty(body.citiesCovered))];
  return body;
};

function assertVehicleCanGoLive(v) {
  if (v.status !== 'active') return;
  const p = v.pricing || {};
  if (!(p.perDay > 0 || p.perKm > 0 || (v.routes || []).length)) {
    throw ApiError.badRequest('Add a per-day price, a per-km price or a route price before making this vehicle live');
  }
}

// GET /api/supplier/vehicles
export const listSupplierVehicles = asyncHandler(async (req, res) => {
  const list = await SupplierVehicle.find({ supplier: req.supplier._id }).sort({ createdAt: -1 }).lean();
  return ok(res, list);
});

// POST /api/supplier/vehicles
export const createSupplierVehicle = asyncHandler(async (req, res) => {
  const v = new SupplierVehicle({
    ...cleanVehicle(req.body),
    supplier: req.supplier._id,
    supplierApproved: req.supplier.status === 'approved',
  });
  if (!req.body.status) v.status = 'draft';
  assertVehicleCanGoLive(v);
  try {
    await v.save();
  } catch (err) {
    if (err.code === 11000) throw ApiError.conflict('You have already added a vehicle with this registration number');
    throw err;
  }
  return created(res, v);
});

// GET /api/supplier/vehicles/:id
export const getSupplierVehicle = asyncHandler(async (req, res) => ok(res, await ownVehicle(req)));

// PATCH /api/supplier/vehicles/:id
export const updateSupplierVehicle = asyncHandler(async (req, res) => {
  const v = await ownVehicle(req);
  v.set(cleanVehicle(req.body));
  assertVehicleCanGoLive(v);
  try {
    await v.save();
  } catch (err) {
    if (err.code === 11000) throw ApiError.conflict('You have already added a vehicle with this registration number');
    throw err;
  }
  return ok(res, v);
});

// PATCH /api/supplier/vehicles/:id/status
export const setSupplierVehicleStatus = asyncHandler(async (req, res) => {
  const v = await ownVehicle(req);
  v.status = req.body.status;
  assertVehicleCanGoLive(v);
  await v.save();
  return ok(res, v);
});

// DELETE /api/supplier/vehicles/:id
export const deleteSupplierVehicle = asyncHandler(async (req, res) => {
  const v = await ownVehicle(req);
  await v.deleteOne();
  return ok(res, { deleted: true });
});
