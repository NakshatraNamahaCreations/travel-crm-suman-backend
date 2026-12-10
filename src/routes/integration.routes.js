import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { can, roleOrCan } from '../middleware/auth.js';
import {
  listIntegrations, getIntegration, createIntegration, updateIntegration, removeIntegration,
  rotateIntegration, listIntegrationLeads, removeDuplicateLeads,
  metaConnectUrl, metaRefresh, metaTogglePage, metaSync, sheetPreview, sheetSync,
} from '../controllers/integration.controller.js';
import {
  googleLead, metaVerify, metaLead, metaOAuthCallback,
} from '../controllers/integrationIngest.controller.js';

// Settings: Leads › Integrations. Mounted inside the tenant wall behind the `leads` module.
// Admin/manager, or someone given "Lead Sources, Tracking & Assignment › Edit" — an integration
// holds the credentials that let outsiders create leads, so it is never open by default.
export const integrationRoutes = Router();
const read = roleOrCan(['admin', 'manager'], 'leads.edit', 'view.lead_integrations');
const edit = can('leads.edit');

integrationRoutes.get('/', read, listIntegrations);
integrationRoutes.post('/', edit, createIntegration);
integrationRoutes.post('/sheet/preview', edit, sheetPreview);
integrationRoutes.get('/:id', read, getIntegration);
integrationRoutes.get('/:id/leads', read, listIntegrationLeads);
integrationRoutes.patch('/:id', edit, updateIntegration);
integrationRoutes.delete('/:id', edit, removeIntegration);
integrationRoutes.post('/:id/rotate', edit, rotateIntegration);
integrationRoutes.get('/:id/meta/connect-url', edit, metaConnectUrl);
integrationRoutes.post('/:id/meta/refresh', edit, metaRefresh);
integrationRoutes.patch('/:id/meta/pages/:pageId', edit, metaTogglePage);
integrationRoutes.post('/:id/meta/sync', edit, metaSync);
integrationRoutes.post('/:id/sheet/sync', edit, sheetSync);
integrationRoutes.post('/:id/remove-duplicates', edit, removeDuplicateLeads);

// PUBLIC receivers, mounted under /public outside the auth wall. The token is the credential.
// Limits are per IP; Google's and Meta's delivery servers are few, so these are generous.
export const integrationIngestRoutes = Router();
const limit = (max) => rateLimit({
  windowMs: 5 * 60 * 1000,
  max,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many requests. Please try again shortly.' },
});

integrationIngestRoutes.post('/integrations/google/:token', limit(300), googleLead);
// Declared before '/integrations/meta/:token' so "meta-oauth" is never read as a token.
integrationIngestRoutes.get('/integrations/meta-oauth/callback', limit(60), metaOAuthCallback);
integrationIngestRoutes.get('/integrations/meta/:token', limit(120), metaVerify);
integrationIngestRoutes.post('/integrations/meta/:token', limit(300), metaLead);
// A landing page in a visitor's browser: tighter, like the website form.
