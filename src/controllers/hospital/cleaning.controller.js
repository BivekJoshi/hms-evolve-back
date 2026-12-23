import * as cleaning from '../../services/hospital/cleaning.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** What has to be cleaned. A change answers with everything still to do. */

const read = (list) => asyncHandler(async (req, res) => res.status(200).json({ success: true, ...(await list(req)) }));

/** GET /cleaning?list=OPEN|CLOSED&page= */
export const getCleaning = read((req) => cleaning.listCleaning(req.hospital.id, req.query));
export const getPlaces = read(async (req) => ({ wards: await cleaning.cleaningPlaces(req.hospital.id) }));

const answer = (status, message, change) =>
  asyncHandler(async (req, res) => {
    await change(req.user, Number(req.params.cleaningId), req.body || {});
    res.status(status).json({ success: true, message, ...(await cleaning.listCleaning(req.hospital.id, {})) });
  });
export const postCleaning = answer(201, 'On the cleaning list', (user, _, body) => cleaning.askCleaning(user, body));
export const start = answer(200, 'Started cleaning', cleaning.startCleaning);
export const finish = answer(200, 'Cleaned', cleaning.finishCleaning);
export const drop = answer(200, 'Taken off the cleaning list', cleaning.dropCleaning);
