import * as meals from '../../services/hospital/meal.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Meals of admitted patients. A change answers with the list it was made on. */

const list = (req, query) => meals.kitchenList(req.hospital.id, query);

/** GET /meals?mealId=&day=2026-12-23 */
export const getKitchenList = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, list: await list(req, req.query) });
});

/** POST /meals/marks — `{ mealId, day, marks: [{ admissionId, isTaken, note }], anyway }` */
export const postMarks = asyncHandler(async (req, res) => {
  const { done, refused, mealName, ...of } = await meals.markMeals(req.user, req.body || {});
  res.status(201).json({ success: true, message: `${mealName}: ${done} marked`, refused, list: await list(req, of) });
});

export const cancelMark = asyncHandler(async (req, res) => {
  const of = await meals.takeBackMeal(req.user, Number(req.params.servingId), req.body || {});
  res.status(200).json({ success: true, message: 'Taken back', list: await list(req, of) });
});

const withTimes = (status, message, change) =>
  asyncHandler(async (req, res) => {
    await change(req.hospital.id, req);
    res.status(status).json({ success: true, message, times: await meals.listTimes(req.hospital.id) });
  });
export const getTimes = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, times: await meals.listTimes(req.hospital.id) });
});
/** POST /meals/times — `{ name, startsAt: "08:00", serviceId }` */
export const postTime = withTimes(201, 'Meal added', (hospitalId, req) => meals.addTime(hospitalId, req.body || {}));
export const putTime = withTimes(200, 'Meal saved', (hospitalId, req) => meals.changeTime(hospitalId, Number(req.params.mealId), req.body || {}));
