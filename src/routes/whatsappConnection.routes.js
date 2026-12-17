import { Router } from 'express';
import { protect, can } from '../middleware/auth.js';
import {
  getConnection,
  connect,
  getQr,
  disconnect,
  removeConnection,
} from '../controllers/whatsappConnection.controller.js';

// The organization's own linked WhatsApp number. Mounted behind requireModule('whatsapp') in
// routes/index.js. Reading the state is open to anyone in the module (an agent benefits from
// seeing that sending is live); linking or unlinking the company's number changes who every
// guest hears from, so it takes the whatsapp.edit permission.
const router = Router();
router.use(protect);

// An admin links the company's number and needs the WhatsApp permission for it. Every other
// user links only their own personal number, which changes nobody else's messages.
const forCompany = (perm) => (req, res, next) => (req.user?.role === 'admin' ? can(perm)(req, res, next) : next());

router.get('/', getConnection);
router.get('/qr', forCompany('whatsapp.edit'), getQr);
router.post('/connect', forCompany('whatsapp.edit'), connect);
router.post('/disconnect', forCompany('whatsapp.edit'), disconnect);
router.delete('/', forCompany('whatsapp.delete'), removeConnection);

export default router;
