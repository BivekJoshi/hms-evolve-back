import { sendPrivateFile } from '../../lib/documentFile.js';
import { findLogo, readLetterhead, removeLogo, saveLetterhead, saveLogo } from '../../services/hospital/letterhead.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

export const getLetterhead = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, letterhead: await readLetterhead(req.hospital.id) });
});

export const editLetterhead = asyncHandler(async (req, res) => {
  const letterhead = await saveLetterhead(req.hospital.id, req.body || {});
  res.status(200).json({ success: true, message: 'Letterhead saved', letterhead });
});

export const putLogo = asyncHandler(async (req, res) => {
  const letterhead = await saveLogo(req.hospital.id, req.file);
  res.status(200).json({ success: true, message: 'The logo is now on every paper', letterhead });
});

export const deleteLogo = asyncHandler(async (req, res) => {
  const letterhead = await removeLogo(req.hospital.id);
  res.status(200).json({ success: true, message: 'Papers are printed without a logo', letterhead });
});

/** GET /api/hospital/logo — for everyone who works here: it is on what they print. */
export const viewLogo = asyncHandler(async (req, res) => {
  const { path, ...file } = await findLogo(req.hospital.id);
  sendPrivateFile(res, path, file);
});
