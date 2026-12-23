import { changePackage, createPackage, listPackages } from '../../services/hospital/package.service.js';
import { getSale as readSale, listSales, sellPackage } from '../../services/hospital/packageSale.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** GET /packages?from=2026-12-01&to=2026-12-31 — the days are those `sold` counts. */
export const getPackages = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, packages: await listPackages(req.hospital.id, req.query) });
});

/** POST /packages — `{ name, price, note, testIds, studyIds, services: [{ serviceId, quantity }] }` */
export const addPackage = asyncHandler(async (req, res) => {
  const saved = await createPackage(req.hospital.id, req.body || {});
  res.status(201).json({ success: true, message: `${saved.name} added`, package: saved });
});

/** PUT /packages/:id — the same, or only `{ isActive }`. */
export const editPackage = asyncHandler(async (req, res) => {
  const saved = await changePackage(req.hospital.id, Number(req.params.packageId), req.body || {});
  res.status(200).json({ success: true, message: `${saved.name} saved. What was sold already stays the same.`, package: saved });
});

/** GET /packages/sales?day=&patientId=&search=&page= */
export const getSales = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listSales(req.user, req.query)) });
});

export const getSale = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, sale: await readSale(req.user, Number(req.params.packageSaleId)) });
});

/** POST /packages/sales — `{ patientId, packageId, seenAt, payment, anyway }` */
export const sell = asyncHandler(async (req, res) => {
  const { bill, sale } = await sellPackage(req.user, req.body || {});
  res.status(201).json({ success: true, message: `${sale.name} sold, bill ${bill.billNo}`, bill, sale });
});
