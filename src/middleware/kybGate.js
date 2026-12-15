import { ApiError } from '../utils/ApiError.js';

/**
 * Hospital features are locked until verification is approved. The `code` tells
 * the frontend to send the user to the KYB wizard rather than show an error.
 * Use after requireAuth and requireHospital.
 */
export const kybGate = (req, res, next) => {
  const status = req.hospital?.status;

  if (status === 'ACTIVE') return next();

  if (status === 'SUSPENDED') {
    return next(ApiError.forbidden(`${req.hospital.name} is suspended`, { code: 'HOSPITAL_SUSPENDED' }));
  }

  return next(
    ApiError.forbidden('Complete your hospital verification (KYB) before using this feature', {
      code: 'KYB_REQUIRED',
      hospitalStatus: status,
    }),
  );
};

export default kybGate;
