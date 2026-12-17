import { sendPrivateFile } from '../../lib/documentFile.js';
import { addDoctorElsewhere, removeDoctorElsewhere, updateDoctorElsewhere } from '../../services/hospital/patientDoctor.service.js';
import { addContact, removeContact, updateContact } from '../../services/hospital/patientContact.service.js';
import {
  addAllergy,
  addProblem,
  addVaccination,
  addWarning,
  cancelDeath,
  closeProblem,
  decideResuscitation,
  endWarning,
  recordDeath,
  removeAllergy,
  removeVaccination,
  takeConsent,
  withdrawConsent,
} from '../../services/hospital/patientHealth.service.js';
import { listFilterChoices } from '../../services/hospital/patientFilter.service.js';
import { addPaper, readPaper, removePaper } from '../../services/hospital/patientPaper.service.js';
import { readPhoto, removePhoto, savePhoto } from '../../services/hospital/patientPhoto.service.js';
import { listRecords, openRecord } from '../../services/hospital/patientRecord.service.js';
import { answerReferral, cancelReferral, listColleagues, listReferrals, refer } from '../../services/hospital/referral.service.js';
import { addWound, addWoundCheck, closeWound, readWoundPhoto } from '../../services/hospital/wound.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/**
 * A patient's record. Every change answers with all of it, as this person may see it: null
 * when the change itself closed it to them, such as a referral they said no to.
 */

const patientId = (req) => Number(req.params.patientId);

const recordNow = (user, id) =>
  openRecord(user, id).catch((error) => {
    if (error.statusCode === 404) return null;
    throw error;
  });

/** `change(user, patientId, …ids named in the address, body, file)` */
const answer = (status, message, change, ...ids) =>
  asyncHandler(async (req, res) => {
    await change(req.user, patientId(req), ...ids.map((name) => Number(req.params[name])), req.body || {}, req.file);
    res.status(status).json({ success: true, message, record: await recordNow(req.user, patientId(req)) });
  });

const file = (read, ...ids) =>
  asyncHandler(async (req, res) => {
    const { path, ...details } = await read(req.user, patientId(req), ...ids.map((name) => Number(req.params[name])));
    sendPrivateFile(res, path, details);
  });

/**
 * GET /records?search=&page= — the patients this person may open. Also narrowed by
 * problem, gender, ageFrom, ageTo, address, standing, insurance, registeredFrom,
 * registeredTo, and by their last time here: seen=NEVER, seenFrom, seenTo, departmentId, doctorId.
 */
export const getRecords = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listRecords(req.user, req.query)) });
});

/** GET /records/filters — the departments, doctors and insurers to narrow it by. */
export const getRecordFilters = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listFilterChoices(req.user)) });
});

export const getRecord = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, record: await openRecord(req.user, patientId(req)) });
});

export const postContact = answer(201, 'Contact added', addContact);
export const putContact = answer(200, 'Contact updated', updateContact, 'contactId');
export const deleteContact = answer(200, 'Contact removed', removeContact, 'contactId');

/** POST …/papers — the form fields `kind`, `title`, `day` and `file`. */
export const postPaper = answer(201, 'Added to the papers', addPaper);
export const getPaper = file(readPaper, 'paperId');
export const deletePaper = answer(200, 'Paper taken off', removePaper, 'paperId');

export const putPhoto = answer(200, 'Photo saved', savePhoto);
export const getPhoto = file(readPhoto);
export const deletePhoto = answer(200, 'Photo removed', removePhoto);

export const postDoctorElsewhere = answer(201, 'Doctor added', addDoctorElsewhere);
export const putDoctorElsewhere = answer(200, 'Doctor updated', updateDoctorElsewhere, 'elsewhereId');
export const deleteDoctorElsewhere = answer(200, 'Doctor removed', removeDoctorElsewhere, 'elsewhereId');

export const postAllergy = answer(201, 'Allergies updated', addAllergy);
export const deleteAllergy = answer(200, 'Allergy removed', removeAllergy, 'allergyId');
export const postVaccination = answer(201, 'Vaccination added', addVaccination);
export const dropVaccination = answer(200, 'Vaccination removed', removeVaccination, 'vaccinationId');
export const postWarning = answer(201, 'Warning added', addWarning);
export const stopWarning = answer(200, 'Warning ended', endWarning, 'warningId');
export const postConsent = answer(201, 'Answer written down', takeConsent);
export const takeBackConsent = answer(200, 'Consent taken back', withdrawConsent, 'consentId');

export const postWound = answer(201, 'Wound added', addWound);
/** POST …/checks — how it looks today, with a photo as the form field `file`. */
export const postWoundCheck = answer(201, 'Saved', addWoundCheck, 'woundId');
export const endWound = answer(200, 'Wound closed', closeWound, 'woundId');
export const getWoundPhoto = file(readWoundPhoto, 'woundId', 'checkId');

// Doctors
export const postProblem = answer(201, 'Problem added', addProblem);
export const endProblem = answer(200, 'Problem closed', closeProblem, 'problemId');
export const postResuscitation = answer(201, 'Decision saved', decideResuscitation);
export const postDeath = answer(201, 'Death recorded', recordDeath);
export const dropDeath = answer(200, 'Taken off the record', cancelDeath);
export const postReferral = answer(201, 'Referral sent', refer);
export const replyToReferral = answer(200, 'Answer sent', answerReferral, 'referralId');
export const stopReferral = answer(200, 'Referral cancelled', cancelReferral, 'referralId');

/** GET /referrals?list=IN|OUT|BOOK&page= */
export const getReferrals = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listReferrals(req.user, req.query)) });
});

/** GET /referrals/doctors — whom a doctor can refer to. */
export const getColleagues = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, doctors: await listColleagues(req.user) });
});
