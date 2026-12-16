import { sendPrivateFile } from '../../lib/documentFile.js';
import { addLicence, endLicence, listLicences, readLicenceFile, renewLicence } from '../../services/hospital/licence.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** The hospital's own licences. Every change answers with all of them. */

const idOf = (req) => Number(req.params.licenceId);

export const getLicences = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listLicences(req.hospital.id)) });
});

const answer = (status, message, change) =>
  asyncHandler(async (req, res) => {
    await change(req);
    res.status(status).json({ success: true, message, ...(await listLicences(req.hospital.id)) });
  });
export const postLicence = answer(201, 'Licence added', (req) => addLicence(req.user, req.body || {}, req.file));
export const renew = answer(201, 'Licence renewed', (req) => renewLicence(req.user, idOf(req), req.body || {}, req.file));
export const close = answer(200, 'Licence closed', (req) => endLicence(req.user, idOf(req), req.body || {}));

export const getLicenceFile = asyncHandler(async (req, res) => {
  const { path, ...details } = await readLicenceFile(req.hospital.id, idOf(req));
  sendPrivateFile(res, path, details);
});
