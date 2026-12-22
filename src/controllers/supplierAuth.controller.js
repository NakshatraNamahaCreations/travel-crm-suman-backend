import { Supplier } from '../models/Supplier.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ok, created } from '../utils/apiResponse.js';
import { uploadImageUnique, cloudinaryEnabled } from '../utils/cloudinary.js';
import { signSupplierToken, supplierAccessError } from '../middleware/supplierAuth.js';
import { sendSupplierReceivedEmail } from '../utils/supplierEmail.js';

// Supplier Marketplace: public sign-up, sign-in, and file uploads.

// POST /api/supplier-auth/signup
// New suppliers start 'pending' and cannot sign in until the platform owner approves them.
// A REJECTED supplier may sign up again with the same email: the old record is updated and
// goes back to 'pending', so they do not need a second email address.
export const supplierSignup = asyncHandler(async (req, res) => {
  const body = req.body;
  if (body.type !== 'transport') body.transportKinds = [];
  if (body.type !== 'transport' && body.documents) delete body.documents.vehicleRc;

  let supplier = await Supplier.findOne({ email: body.email });
  if (supplier && supplier.status !== 'rejected') {
    throw ApiError.conflict('This email is already registered. Please sign in, or use another email.');
  }

  if (supplier) {
    supplier.set({ ...body, status: 'pending', rejectionReason: undefined });
    supplier.statusHistory.push({ status: 'pending', reason: 'Signed up again after rejection' });
  } else {
    supplier = new Supplier({ ...body, status: 'pending', statusHistory: [{ status: 'pending', reason: 'Signed up' }] });
  }
  await supplier.save();

  // Fire and forget: the sign-up is done whether or not the email goes out.
  sendSupplierReceivedEmail(supplier).catch(() => {});

  return created(res, {
    status: 'pending',
    message: 'Thank you! Your application has been sent. We will email you once it is approved.',
  });
});

// POST /api/supplier-auth/login
export const supplierLogin = asyncHandler(async (req, res) => {
  const { email, password } = req.body;
  const supplier = await Supplier.findOne({ email }).select('+password');
  // Same message for a wrong email and a wrong password, so nobody can probe which emails exist.
  if (!supplier || !(await supplier.comparePassword(password))) {
    throw ApiError.unauthorized('Invalid email or password');
  }
  const denied = supplierAccessError(supplier);
  if (denied) throw denied;

  supplier.lastLoginAt = new Date();
  await supplier.save();
  supplier.password = undefined;
  return ok(res, { supplier, token: signSupplierToken(supplier) });
});

// GET /api/supplier-auth/me (protectSupplier)
export const supplierMe = asyncHandler(async (req, res) => ok(res, { supplier: req.supplier }));

const ALLOWED_FILE = (mime = '') => mime.startsWith('image/') || mime === 'application/pdf';

// POST /api/supplier-auth/upload (public, rate-limited) and POST /api/supplier/uploads (signed in)
// Takes one image or PDF (multipart field 'file') and returns its hosted link. Same Cloudinary
// set-up as the CRM's own image uploads (routes/upload.routes.js).
export const supplierUpload = asyncHandler(async (req, res) => {
  if (!req.file) throw ApiError.badRequest('No file uploaded');
  if (!ALLOWED_FILE(req.file.mimetype)) throw ApiError.badRequest('Please upload an image (JPG, PNG) or a PDF');
  if (!cloudinaryEnabled()) throw ApiError.badRequest('File upload is not set up on the server yet. Please try again later.');

  const folder = req.supplier ? `travel-crm/suppliers/${req.supplier._id}` : 'travel-crm/suppliers/signup';
  const dataUri = `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`;
  const url = await uploadImageUnique(dataUri, folder);
  return ok(res, { url, name: req.file.originalname, type: req.file.mimetype });
});
