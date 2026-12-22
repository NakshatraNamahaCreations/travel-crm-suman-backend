import { Router } from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { validate } from '../middleware/validate.js';
import { protectSupplier } from '../middleware/supplierAuth.js';
import {
  supplierSignupSchema, supplierLoginSchema, supplierProfileSchema, bankSchema,
  supplierPasswordSchema, hotelSchema, roomTypeSchema, availabilitySchema, vehicleSchema,
  listingStatusSchema,
} from '../validators/supplier.validator.js';
import { supplierSignup, supplierLogin, supplierMe, supplierUpload } from '../controllers/supplierAuth.controller.js';
import {
  requireSupplierType, supplierDashboard, getSupplierProfile, updateSupplierProfile,
  updateSupplierBank, changeSupplierPassword,
  listSupplierHotels, createSupplierHotel, getSupplierHotel, updateSupplierHotel,
  setSupplierHotelStatus, deleteSupplierHotel, addSupplierRoom, updateSupplierRoom,
  deleteSupplierRoom, getRoomAvailability, setRoomAvailability,
  listSupplierVehicles, createSupplierVehicle, getSupplierVehicle, updateSupplierVehicle,
  setSupplierVehicleStatus, deleteSupplierVehicle,
} from '../controllers/supplierPortal.controller.js';

// Supplier Marketplace. Mounted in routes/index.js ABOVE the CRM's protect + tenantContext
// wall: suppliers have their own sign-in (middleware/supplierAuth.js) and no organization.

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });

const limit = (max, windowMs, message) => rateLimit({
  windowMs,
  max,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message },
});
const signupLimiter = limit(10, 60 * 60 * 1000, 'Too many sign-ups from this address. Please try again later.');
const loginLimiter = limit(20, 15 * 60 * 1000, 'Too many sign-in attempts. Please wait a few minutes and try again.');
const uploadLimiter = limit(40, 60 * 60 * 1000, 'Too many uploads from this address. Please try again later.');

// ---- /api/supplier-auth (public, except /me) ----
export const supplierAuthRoutes = Router();
supplierAuthRoutes.post('/signup', signupLimiter, validate(supplierSignupSchema), supplierSignup);
supplierAuthRoutes.post('/login', loginLimiter, validate(supplierLoginSchema), supplierLogin);
supplierAuthRoutes.get('/me', protectSupplier, supplierMe);
// Documents picked on the sign-up form, before the supplier has an account.
supplierAuthRoutes.post('/upload', uploadLimiter, upload.single('file'), supplierUpload);

// ---- /api/supplier (signed-in supplier only) ----
export const supplierRoutes = Router();
supplierRoutes.use(protectSupplier);

supplierRoutes.get('/dashboard', supplierDashboard);
supplierRoutes.get('/profile', getSupplierProfile);
supplierRoutes.patch('/profile', validate(supplierProfileSchema), updateSupplierProfile);
supplierRoutes.patch('/profile/bank', validate(bankSchema), updateSupplierBank);
supplierRoutes.post('/profile/password', validate(supplierPasswordSchema), changeSupplierPassword);
supplierRoutes.post('/uploads', upload.single('file'), supplierUpload);

const hotels = Router();
hotels.use(requireSupplierType('hotel'));
hotels.get('/', listSupplierHotels);
hotels.post('/', validate(hotelSchema), createSupplierHotel);
hotels.get('/:id', getSupplierHotel);
hotels.patch('/:id', validate(hotelSchema), updateSupplierHotel);
hotels.patch('/:id/status', validate(listingStatusSchema), setSupplierHotelStatus);
hotels.delete('/:id', deleteSupplierHotel);
hotels.post('/:id/rooms', validate(roomTypeSchema), addSupplierRoom);
hotels.patch('/:id/rooms/:roomId', validate(roomTypeSchema), updateSupplierRoom);
hotels.delete('/:id/rooms/:roomId', deleteSupplierRoom);
hotels.get('/:id/rooms/:roomId/availability', getRoomAvailability);
hotels.put('/:id/rooms/:roomId/availability', validate(availabilitySchema), setRoomAvailability);
supplierRoutes.use('/hotels', hotels);

const vehicles = Router();
vehicles.use(requireSupplierType('transport'));
vehicles.get('/', listSupplierVehicles);
vehicles.post('/', validate(vehicleSchema), createSupplierVehicle);
vehicles.get('/:id', getSupplierVehicle);
vehicles.patch('/:id', validate(vehicleSchema), updateSupplierVehicle);
vehicles.patch('/:id/status', validate(listingStatusSchema), setSupplierVehicleStatus);
vehicles.delete('/:id', deleteSupplierVehicle);
supplierRoutes.use('/vehicles', vehicles);

// Anything else under /api/supplier answers 404 here rather than falling through to the
// CRM routes below it in routes/index.js.
supplierRoutes.use((req, res) => res.status(404).json({ success: false, message: `Route not found: ${req.method} ${req.originalUrl}` }));
