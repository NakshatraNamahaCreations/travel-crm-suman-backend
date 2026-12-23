import { z } from 'zod';
import { checkGstin } from '../utils/gstin.js';
import { SUPPLIER_TYPES, TRANSPORT_KINDS } from '../models/Supplier.js';
import { VEHICLE_TYPES } from '../models/SupplierVehicle.js';
import { LISTING_STATUSES } from '../models/supplierShared.js';

// Input rules for the Supplier Marketplace (sign-up, supplier's own data, owner actions).

// Trimmed text with any HTML tags and control characters removed.
const clean = (s) => String(s).replace(/<[^>]*>/g, '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
const text = (max = 200) => z.string().max(max * 2).transform(clean).pipe(z.string().max(max));
const reqText = (label, max = 200) =>
  z.string({ required_error: `${label} is required` }).max(max * 2).transform(clean)
    .pipe(z.string().min(1, `${label} is required`).max(max));
const optText = (max = 200) => text(max).optional();

// Money and counts arrive from forms as strings or numbers; '' means "not set".
const blankToUndef = (v) => (v === '' || v === null ? undefined : v);
const money = z.preprocess(blankToUndef, z.coerce.number().min(0, 'Amount cannot be negative').max(10_000_000).optional());
const reqMoney = (label) => z.preprocess(blankToUndef, z.coerce.number({ required_error: `${label} is required`, invalid_type_error: `${label} must be a number` }).min(0).max(10_000_000));
const count = (min = 0, max = 10_000) => z.preprocess(blankToUndef, z.coerce.number().int().min(min).max(max).optional());

const url = z.string().trim().max(1000).refine((v) => /^https?:\/\//i.test(v), 'Must be a web link (https://…)');
const optUrl = z.union([url, z.literal('')]).optional();
const photos = z.array(url).max(20).optional();
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD');

const phone = z.string().trim().transform((v) => v.replace(/[\s-]/g, ''))
  .pipe(z.string().regex(/^\+?\d{10,13}$/, 'Enter a valid phone number (10 digits)'));
const optPhone = z.union([phone, z.literal('')]).optional();
const email = z.string().trim().toLowerCase().email('Enter a valid email');
const password = z.string().min(6, 'Password must be at least 6 characters').max(100);

const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const pan = z.string().trim().toUpperCase().regex(PAN, 'Enter a valid PAN, like ABCDE1234F');
const gstin = z.string().optional().transform((v, ctx) => {
  if (!v || !String(v).trim()) return '';
  const r = checkGstin(v);
  if (!r.ok) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: r.error });
    return z.NEVER;
  }
  return r.value;
});

export const bankSchema = z.object({
  accountHolder: reqText('Account holder name', 120),
  accountNumber: z.string().trim().transform((v) => v.replace(/\s/g, ''))
    .pipe(z.string().regex(/^\d{6,18}$/, 'Account number should be 6 to 18 digits')),
  ifsc: z.string().trim().toUpperCase().regex(IFSC, 'Enter a valid IFSC, like SBIN0001234'),
  bankName: reqText('Bank name', 120),
});

const documents = z.object({
  gstCertificate: optUrl,
  panCard: optUrl,
  tradeLicence: optUrl,
  vehicleRc: optUrl,
}).partial();

export const supplierSignupSchema = z.object({
  type: z.enum(SUPPLIER_TYPES, { errorMap: () => ({ message: 'Choose Hotel or Transport' }) }),
  transportKinds: z.array(z.enum(TRANSPORT_KINDS)).max(3).optional(),
  businessName: reqText('Business name', 150),
  contactName: reqText('Contact person', 100),
  phone,
  email,
  password,
  address: reqText('Address', 400),
  city: reqText('City', 80),
  state: reqText('State', 80),
  pincode: z.union([z.string().trim().regex(/^\d{6}$/, 'PIN code should be 6 digits'), z.literal('')]).optional(),
  gstin,
  pan,
  bank: bankSchema,
  documents: documents.optional(),
}).superRefine((v, ctx) => {
  if (!v.documents?.panCard) ctx.addIssue({ code: 'custom', path: ['documents', 'panCard'], message: 'Please upload your PAN card' });
  if (v.gstin && !v.documents?.gstCertificate) ctx.addIssue({ code: 'custom', path: ['documents', 'gstCertificate'], message: 'Please upload your GST certificate' });
  if (v.type === 'transport' && !v.transportKinds?.length) ctx.addIssue({ code: 'custom', path: ['transportKinds'], message: 'Choose at least one: Cab, Tempo or Bus' });
});

export const supplierLoginSchema = z.object({
  email,
  password: z.string().min(1, 'Enter your password'),
});

// Supplier's own profile (Profile & Bank page). Business name, type, PAN and GSTIN are fixed
// after approval; changes there go through the platform owner.
export const supplierProfileSchema = z.object({
  contactName: reqText('Contact person', 100),
  phone,
  address: reqText('Address', 400),
  city: reqText('City', 80),
  state: reqText('State', 80),
  pincode: z.union([z.string().trim().regex(/^\d{6}$/, 'PIN code should be 6 digits'), z.literal('')]).optional(),
  documents: documents.optional(),
}).partial({ documents: true });

export const supplierPasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password'),
  newPassword: password,
});

// ---- listings ----

const cancellation = z.object({
  freeUntilDays: count(0, 365),
  tiers: z.array(z.object({
    withinDays: z.preprocess(blankToUndef, z.coerce.number().int().min(0).max(365)),
    chargePercent: z.preprocess(blankToUndef, z.coerce.number().min(0).max(100)),
  })).max(10).optional(),
  notes: optText(1000),
}).optional();

const season = z.object({
  _id: z.string().optional(),
  name: optText(80),
  from: ymd,
  to: ymd,
  price: reqMoney('Season price'),
  cpPrice: money,
  mapPrice: money,
  apPrice: money,
}).refine((s) => s.from <= s.to, { message: 'Season end date must be on or after the start date', path: ['to'] });

export const roomTypeSchema = z.object({
  name: reqText('Room name', 80),
  photos,
  maxAdults: count(1, 20),
  maxChildren: count(0, 20),
  totalRooms: count(0, 2000),
  basePrice: reqMoney('Room only price'),
  cpPrice: money,
  mapPrice: money,
  apPrice: money,
  extraAdult: money,
  childWithBed: money,
  childWithoutBed: money,
  seasons: z.array(season).max(50).optional(),
  status: z.enum(['active', 'inactive']).optional(),
});

const latlng = (min, max) => z.preprocess(blankToUndef, z.coerce.number().min(min).max(max).optional());

export const hotelSchema = z.object({
  name: reqText('Hotel name', 150),
  starRating: count(0, 5),
  address: optText(400),
  city: reqText('City', 80),
  state: optText(80),
  pincode: optText(10),
  location: z.object({ lat: latlng(-90, 90), lng: latlng(-180, 180), mapUrl: optUrl }).optional(),
  description: optText(4000),
  photos,
  amenities: z.array(text(60)).max(60).optional(),
  checkInTime: optText(20),
  checkOutTime: optText(20),
  childEbAge: z.object({ from: count(0, 17), to: count(0, 17) }).optional()
    .refine((v) => !v || v.from == null || v.to == null || v.from <= v.to, { message: 'Child age "from" must be less than "to"' }),
  paymentPreference: optText(200),
  cancellation,
  terms: optText(8000),
  status: z.enum(LISTING_STATUSES).optional(),
});

export const availabilitySchema = z.object({
  from: ymd,
  to: ymd,
  // Set how many rooms are free, close the dates, open them again, or clear back to default.
  action: z.enum(['set', 'close', 'open', 'reset']),
  freeRooms: count(0, 2000),
}).refine((v) => v.from <= v.to, { message: 'End date must be on or after the start date', path: ['to'] })
  .refine((v) => v.action !== 'set' || v.freeRooms !== undefined, { message: 'Enter the number of free rooms', path: ['freeRooms'] });

export const vehicleSchema = z.object({
  vehicleType: z.enum(VEHICLE_TYPES, { errorMap: () => ({ message: 'Choose a vehicle type' }) }),
  model: reqText('Model', 80),
  registrationNumber: z.string().trim().toUpperCase().transform((v) => v.replace(/[\s-]/g, ''))
    .pipe(z.string().regex(/^[A-Z0-9]{6,12}$/, 'Enter a valid registration number, like KA01AB1234')),
  photos,
  seats: z.preprocess(blankToUndef, z.coerce.number({ required_error: 'Seats is required' }).int().min(1).max(100)),
  ac: z.boolean().optional(),
  driverName: optText(80),
  driverPhone: optPhone,
  rcDocument: optUrl,
  pricing: z.object({ perDay: money, perKm: money, minKmPerDay: count(0, 2000) }).optional(),
  routes: z.array(z.object({
    from: reqText('From', 80),
    to: reqText('To', 80),
    price: reqMoney('Route price'),
    notes: optText(120),
  })).max(100).optional(),
  baseCity: optText(80),
  citiesCovered: z.array(text(80)).max(100).optional(),
  unavailable: z.array(z.object({ from: ymd, to: ymd, reason: optText(120) })
    .refine((u) => u.from <= u.to, { message: 'End date must be on or after the start date', path: ['to'] })).max(200).optional(),
  cancellation,
  terms: optText(8000),
  status: z.enum(LISTING_STATUSES).optional(),
});

export const listingStatusSchema = z.object({ status: z.enum(LISTING_STATUSES) });

// ---- owner actions ----
export const reasonSchema = z.object({ reason: reqText('Reason', 500) });
export const optionalReasonSchema = z.object({ reason: optText(500) });
