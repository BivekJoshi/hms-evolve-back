import { Router } from 'express';
import * as meals from '../controllers/hospital/meal.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';

/** Meals of a verified hospital's patients. Mounted at /api/hospital/meals, behind its guards. */
const router = Router();
for (const name of ['mealId', 'servingId']) router.param(name, idParam);

const setup = requirePermission('meal:setup');
router.get('/times', setup, meals.getTimes);
router.post('/times', setup, meals.postTime);
router.put('/times/:mealId', setup, meals.putTime);

const serve = requirePermission('meal:serve');
router.get('/', serve, meals.getKitchenList);
router.post('/marks', serve, meals.postMarks);
router.post('/marks/:servingId/cancel', serve, meals.cancelMark);

export default router;
