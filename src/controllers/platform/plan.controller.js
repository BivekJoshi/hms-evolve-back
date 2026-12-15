import {
  createPlan,
  deletePlan,
  listAdminPlans,
  updatePlan,
} from '../../services/platform/plan.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Subscription plans, managed by platform admins. */

export const listPlans = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, plans: await listAdminPlans() });
});

export const addPlan = asyncHandler(async (req, res) => {
  const plan = await createPlan(req.body || {});
  res.status(201).json({ success: true, message: `${plan.name} plan created`, plan });
});

export const editPlan = asyncHandler(async (req, res) => {
  const plan = await updatePlan(req.params.planId, req.body || {});
  res.status(200).json({ success: true, message: `${plan.name} plan updated`, plan });
});

export const removePlan = asyncHandler(async (req, res) => {
  const plan = await deletePlan(req.params.planId);
  res.status(200).json({ success: true, message: `${plan.name} plan deleted` });
});
