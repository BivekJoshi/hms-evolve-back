import { Router } from 'express';
import {
  approve,
  kybQueue,
  kybReview,
  reject,
  viewDocument,
} from '../controllers/platform/kybReview.controller.js';
import { addPlan, editPlan, listPlans, removePlan } from '../controllers/platform/plan.controller.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

/** Platform administration. Super admins only. Mounted at /api/platform. */
const router = Router();

router.use(requireAuth, requireRole('SUPER_ADMIN'));

router.get('/kyb', kybQueue);
router.get('/kyb/documents/:documentId/file', viewDocument);
router.get('/kyb/:hospitalId', kybReview);
router.post('/kyb/:hospitalId/approve', approve);
router.post('/kyb/:hospitalId/reject', reject);

// Subscription plans
router.get('/plans', listPlans);
router.post('/plans', addPlan);
router.patch('/plans/:planId', editPlan);
router.delete('/plans/:planId', removePlan);

export default router;
