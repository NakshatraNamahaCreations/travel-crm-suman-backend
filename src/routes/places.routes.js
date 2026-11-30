import { Router } from 'express';
import { protect } from '../middleware/auth.js';
import { searchPlaces, getPlace } from '../controllers/places.controller.js';

// Signed-in staff only. The lookup spends the company's Google quota, so it is not something
// an unauthenticated caller gets to run.
const router = Router();
router.use(protect);

router.get('/search', searchPlaces);
router.get('/:placeId', getPlace);

export default router;
