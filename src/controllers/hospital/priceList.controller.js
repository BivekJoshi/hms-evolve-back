import { createService, listServices, updateService } from '../../services/hospital/priceList.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

export const getServices = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, services: await listServices(req.hospital.id) });
});

export const addService = asyncHandler(async (req, res) => {
  const service = await createService(req.hospital.id, req.body || {});
  res.status(201).json({ success: true, message: `${service.name} added to the price list`, service });
});

export const editService = asyncHandler(async (req, res) => {
  const service = await updateService(req.hospital.id, Number(req.params.serviceId), req.body || {});
  res.status(200).json({ success: true, message: `${service.name} updated. Bills already made stay the same.`, service });
});
