import * as imports from '../../services/hospital/listImport.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Lists from a file and as a file. `key` is one of config/listColumns.js. */

export const getLists = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await imports.describeLists(req.hospital.id)) });
});

/** GET /lists/imports?page= — what was brought in so far. */
export const getImports = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await imports.listImports(req.hospital.id, req.query)) });
});

export const checkFile = (key) =>
  asyncHandler(async (req, res) => {
    res.status(200).json({ success: true, result: await imports.checkList(req.user, key, req.file, req.body || {}) });
  });

export const bringIn = (key) =>
  asyncHandler(async (req, res) => {
    const done = await imports.bringIn(req.user, key, req.file, req.body || {});
    res.locals.auditedAs = { text: imports.sayBroughtIn(key, done) };
    const { added } = done.row;
    res.status(done.isNew ? 201 : 200).json({ success: true, message: `${added.toLocaleString('en')} ${added === 1 ? 'line' : 'lines'} brought in`, import: done.row, leftOutFile: done.leftOutFile });
  });

const sendCsv = (res, { name, text }) => res.attachment(name).type('text/csv').send(text);

export const getEmptyFile = (key) => (req, res) => sendCsv(res, imports.emptyFile(key));

export const getFile = (key) =>
  asyncHandler(async (req, res) => {
    const file = await imports.takeOut(req.hospital.id, key);
    res.locals.auditedAs = { text: imports.sayTakenOut(key, file) };
    sendCsv(res, file);
  });
