import { listReviews, writeReview } from '../../services/hospital/review.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** GET /pharmacy/reviews?list=OPEN|DONE&kind=&page= */
export const getReviews = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listReviews(req.user, req.query)) });
});

/** POST /pharmacy/reviews — `{ kind, id, result, note }` */
export const postReview = asyncHandler(async (req, res) => {
  await writeReview(req.user, req.body || {});
  res.status(201).json({ success: true, message: 'Review saved' });
});
