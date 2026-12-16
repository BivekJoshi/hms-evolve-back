import { allowControlled, listControlled, listWitnesses, readRegister } from '../../services/hospital/controlled.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

export const getControlled = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listControlled(req.hospital.id)) });
});

/** PUT /pharmacy/controlled — `{ givesControlled }` */
export const switchControlled = asyncHandler(async (req, res) => {
  const answer = await allowControlled(req.hospital.id, req.body || {});
  res.status(200).json({ success: true, message: `Controlled medicines are ${answer.givesControlled ? 'now' : 'no longer'} given out here`, ...answer });
});

export const getWitnesses = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, people: await listWitnesses(req.user) });
});

/** GET /pharmacy/controlled/:medicineId?from=&to= */
export const getRegister = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, register: await readRegister(req.hospital.id, Number(req.params.medicineId), req.query) });
});
