import { Router } from 'express';
import { validate } from '../middleware/validate.js';
import { reasonSchema, optionalReasonSchema } from '../validators/supplier.validator.js';
import {
  listSuppliers, getSupplier, approveSupplier, rejectSupplier, blockSupplier, unblockSupplier,
} from '../controllers/ownerSupplier.controller.js';

// /api/owner/suppliers — mounted inside owner.routes.js, behind protect + authorize('owner').
const router = Router();

router.get('/', listSuppliers);
router.get('/:id', getSupplier);
router.post('/:id/approve', approveSupplier);
router.post('/:id/reject', validate(reasonSchema), rejectSupplier);
router.post('/:id/block', validate(optionalReasonSchema), blockSupplier);
router.post('/:id/unblock', unblockSupplier);

export default router;
