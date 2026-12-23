import { cancelCertificate, checkCertificate, issueCertificate, listCertificates, openCertificate, readCertificates } from '../../services/hospital/certificate.service.js';
import * as maternity from '../../services/hospital/maternity.service.js';
import { listPregnancies, readMaternity } from '../../services/hospital/maternityView.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Pregnancies and births, and certificates: a section of a patient's page and a list of each. */

const patientId = (req) => Number(req.params.patientId);

const show = (read) =>
  asyncHandler(async (req, res) => {
    res.status(200).json({ success: true, section: await read(req.user, patientId(req)) });
  });

/** `change(user, patientId, …ids named in the address, body)`, then the whole section. */
const answer = (read) => (status, message, change, ...ids) =>
  asyncHandler(async (req, res) => {
    await change(req.user, patientId(req), ...ids.map((name) => Number(req.params[name])), req.body || {});
    res.status(status).json({ success: true, message, section: await read(req.user, patientId(req)) });
  });

const list = (read) =>
  asyncHandler(async (req, res) => {
    res.status(200).json({ success: true, ...(await read(req.user, req.query)) });
  });

/** GET /maternity?list=FOLLOWED|DUE_SOON|OVERDUE|ENDED&search=&page= */
export const getPregnancies = list(listPregnancies);

const withMaternity = answer(readMaternity);
export const getMaternity = show(readMaternity);
export const postPregnancy = withMaternity(201, 'Pregnancy written down', maternity.startPregnancy);
/** POST …/facts: all of them again, and `reason`. */
export const postFacts = withMaternity(201, 'Pregnancy corrected', maternity.rewriteFacts, 'pregnancyId');
export const postCheck = withMaternity(201, 'Check-up saved', maternity.addCheck, 'pregnancyId');
export const dropCheck = withMaternity(200, 'Check-up crossed out', maternity.cancelCheck, 'pregnancyId', 'pregnancyCheckId');
export const postLabour = withMaternity(201, 'Labour reading saved', maternity.addLabour, 'pregnancyId');
export const dropLabour = withMaternity(200, 'Labour reading crossed out', maternity.cancelLabour, 'pregnancyId', 'labourReadingId');
export const postBirth = withMaternity(201, 'Birth written down', maternity.recordBirth, 'pregnancyId');
/** POST …/births/:birthId/correct: the whole birth again, and `reason`. */
export const fixBirth = withMaternity(201, 'Birth corrected', maternity.correctBirth, 'pregnancyId', 'birthId');
export const dropBirth = withMaternity(200, 'Birth cancelled', maternity.cancelBirth, 'pregnancyId', 'birthId');
export const finishPregnancy = withMaternity(200, 'Pregnancy ended', maternity.endPregnancy, 'pregnancyId');
export const goOn = withMaternity(200, 'Pregnancy goes on', maternity.reopenPregnancy, 'pregnancyId');
/** POST …/babies/:babyId/register: `name`, or `patientNo` if the baby has a page already. In the audit log it stands with the new patient. */
export const postBabyPatient = asyncHandler(async (req, res) => {
  res.locals.auditedAs = await maternity.registerBaby(req.user, patientId(req), Number(req.params.babyId), req.body);
  res.status(201).json({ success: true, message: 'The baby has a page of its own', section: await readMaternity(req.user, patientId(req)) });
});
export const postBabyNote = withMaternity(201, 'Note saved', maternity.addBabyNote, 'babyId');

const withCertificates = answer(readCertificates);
export const getCertificatesOf = show(readCertificates);
export const postCertificate = withCertificates(201, 'Certificate written', issueCertificate);
export const dropCertificate = withCertificates(200, 'Certificate cancelled', cancelCertificate, 'certificateId');

/** GET /certificates?search=&page= */
export const getCertificates = list(listCertificates);
export const getCertificate = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await openCertificate(req.user, Number(req.params.certificateId))) });
});
/** POST /certificates/:certificateId/cancel, from the list: for whoever wrote it, also when the patient is no longer theirs */
export const dropFromList = asyncHandler(async (req, res) => {
  const id = Number(req.params.certificateId);
  await cancelCertificate(req.user, null, id, req.body);
  res.status(200).json({ success: true, message: 'Certificate cancelled', ...(await openCertificate(req.user, id)) });
});
/** GET /certificates/check/:certificateCode, the code printed on the paper */
export const getCheck = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, certificate: await checkCertificate(req.user, req.params.certificateCode) });
});
