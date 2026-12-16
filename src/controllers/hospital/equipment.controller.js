import * as register from '../../services/hospital/equipment.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Machines and instruments. A change answers with the one it was about. */

const idOf = (req) => Number(req.params.equipmentId);

/** GET /equipment?list=IN_USE|DUE|BROKEN|RETIRED&search=&page= */
export const getEquipment = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await register.listEquipment(req.hospital.id, req.query)) });
});

export const getOne = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, equipment: await register.getEquipment(req.hospital.id, idOf(req)) });
});

const answer = (status, message, change) =>
  asyncHandler(async (req, res) => {
    const id = await change(req);
    res.status(status).json({ success: true, message, equipment: await register.getEquipment(req.hospital.id, id) });
  });
export const postEquipment = answer(201, 'Added to the register', (req) => register.addEquipment(req.user, req.body || {}));
export const putEquipment = answer(200, 'Saved', (req) => register.changeEquipment(req.user, idOf(req), req.body || {}));
export const reportBroken = answer(201, 'Reported as broken', (req) => register.addEvent(req.user, idOf(req), { ...req.body, kind: 'FAULT', day: null }));
export const postEvent = answer(201, 'Written down', (req) => register.addEvent(req.user, idOf(req), req.body || {}));
