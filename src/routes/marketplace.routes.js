import { Router } from 'express';
import { requireModule } from '../middleware/auth.js';
import { marketHotels, marketVehicles } from '../controllers/marketplace.controller.js';

// /api/marketplace — mounted behind protect + tenantContext. Read-only for every signed-in
// company user whose plan has the matching module.
const router = Router();
router.get('/hotels', requireModule('hotels'), marketHotels);
router.get('/vehicles', requireModule('transport'), marketVehicles);

export default router;
