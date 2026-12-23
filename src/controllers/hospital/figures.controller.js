import { figuresFile, monthlyFigures } from '../../services/hospital/figures.service.js';
import { readLetterhead } from '../../services/hospital/letterhead.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** GET /figures?calendar=BS&month=2083-09, or calendar=AD&month=2026-12. This Nepali month when nothing is asked for. */
export const getFigures = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await monthlyFigures(req.hospital, req.query)) });
});

/** The same for printing, with the hospital's letterhead. An address of its own, so that the audit log knows they left on paper. */
export const getFiguresPaper = asyncHandler(async (req, res) => {
  const figures = await monthlyFigures(req.hospital, req.query);
  res.locals.auditedAs = { text: `Printed the monthly figures: ${figures.month.label}` };
  res.status(200).json({ success: true, ...figures, hospital: await readLetterhead(req.hospital.id) });
});

export const getFiguresFile = asyncHandler(async (req, res) => {
  const { name, text, month } = await figuresFile(req.hospital, req.query);
  res.locals.auditedAs = { text: `Downloaded the monthly figures: ${month.label}` };
  res.attachment(name).type('text/csv').send(text);
});
