import { createTaxRule, listTaxRules, updateTaxRule } from '../../services/hospital/taxRule.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** The hospital's taxes. With no active rule, bills carry no tax. */

export const getTaxRules = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, taxRules: await listTaxRules(req.hospital.id) });
});

export const addTaxRule = asyncHandler(async (req, res) => {
  const taxRule = await createTaxRule(req.hospital.id, req.body || {});
  res.status(201).json({ success: true, message: `${taxRule.name} will be added to new bills`, taxRule });
});

export const editTaxRule = asyncHandler(async (req, res) => {
  const taxRule = await updateTaxRule(req.hospital.id, Number(req.params.taxRuleId), req.body || {});
  res.status(200).json({ success: true, message: `${taxRule.name} updated. Bills already made stay the same.`, taxRule });
});
