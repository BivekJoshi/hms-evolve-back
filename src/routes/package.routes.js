import { Router } from 'express';
import * as packages from '../controllers/hospital/package.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';

/** Check-up packages of a verified hospital. Mounted at /api/hospital/packages, behind its guards. */
const router = Router();
for (const name of ['packageId', 'packageSaleId']) router.param(name, idParam);

// Who bought one
const view = requirePermission('package:view');
router.get('/sales', view, packages.getSales);
router.get('/sales/:packageSaleId', view, packages.getSale);
router.post('/sales', requirePermission('package:sell'), requirePermission('bill:create'), packages.sell);

// What there is to sell. Whoever sells them needs to see it.
const setup = requirePermission('billing:setup');
router.get('/', requirePermission('billing:setup', 'package:sell'), packages.getPackages);
router.post('/', setup, packages.addPackage);
router.put('/:packageId', setup, packages.editPackage);

export default router;
