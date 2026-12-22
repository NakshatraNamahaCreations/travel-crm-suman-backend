// Reading Supplier Marketplace inventory: day-by-day room availability and nightly prices.
// Used by the supplier's own pages now, and meant to be the one place the agent search
// (a later part) reads from, so prices and availability are worked out the same way for both.

import { SupplierRoomAvailability } from '../models/SupplierRoomAvailability.js';

const DAY = 24 * 60 * 60 * 1000;
export const MAX_RANGE_DAYS = 366;

/** 'YYYY-MM-DD' strings from `from` to `to`, both included (UTC, so no time-zone drift). */
export function dateRange(from, to) {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return [];
  const out = [];
  for (let t = start; t <= end && out.length <= MAX_RANGE_DAYS; t += DAY) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

const PLAN_FIELD = { ep: 'basePrice', cp: 'cpPrice', map: 'mapPrice', ap: 'apPrice' };
const SEASON_FIELD = { ep: 'price', cp: 'cpPrice', map: 'mapPrice', ap: 'apPrice' };

/**
 * Price of one room for one night on `date` for a meal plan ('ep' room only, 'cp', 'map',
 * 'ap'). A season covering the date wins over the base price. Returns null when the room
 * is not sold with that meal plan.
 */
export function nightlyRoomPrice(room, date, plan = 'ep') {
  const season = (room.seasons || []).find((s) => s.from <= date && date <= s.to);
  if (season) {
    const v = season[SEASON_FIELD[plan]];
    if (v != null) return v;
    if (plan === 'ep') return season.price;
  }
  const v = room[PLAN_FIELD[plan]];
  return v == null ? null : v;
}

/**
 * One entry per date: { date, freeRooms, closed, price } for a room type. Dates with no
 * saved change use the room type's totalRooms.
 */
export async function roomAvailability(room, from, to) {
  const dates = dateRange(from, to);
  if (!dates.length) return [];
  const rows = await SupplierRoomAvailability.find({
    roomType: room._id,
    date: { $gte: dates[0], $lte: dates[dates.length - 1] },
  }).lean();
  const byDate = new Map(rows.map((r) => [r.date, r]));
  return dates.map((date) => {
    const o = byDate.get(date);
    const free = o?.freeRooms ?? room.totalRooms ?? 0;
    return {
      date,
      freeRooms: Math.min(free, room.totalRooms ?? free),
      closed: !!o?.closed,
      changed: !!o,
      price: nightlyRoomPrice(room, date, 'ep'),
    };
  });
}

/** Is a vehicle free on every date from `from` to `to`? */
export function vehicleFree(vehicle, from, to) {
  return !(vehicle.unavailable || []).some((u) => u.from <= to && from <= u.to);
}

// PART 3 (agent search) starts here. Only live listings of approved, unblocked suppliers may
// be shown to agencies; supplierApproved is kept in step by the owner's actions.
//   SupplierHotel.find({ ...searchableListing, city })   then roomAvailability() per room
//   SupplierVehicle.find({ ...searchableListing, citiesCovered: city })   then vehicleFree()
export const searchableListing = Object.freeze({ status: 'active', supplierApproved: true });
