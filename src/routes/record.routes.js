import { Router } from 'express';
import {
  deleteAllergy,
  deleteContact,
  deleteDoctorElsewhere,
  deletePaper,
  deletePhoto,
  dropDeath,
  dropVaccination,
  endProblem,
  endWound,
  getPaper,
  getPhoto,
  getRecord,
  getRecords,
  getWoundPhoto,
  postAllergy,
  postConsent,
  postContact,
  postDeath,
  postDoctorElsewhere,
  postPaper,
  postProblem,
  postReferral,
  postResuscitation,
  postVaccination,
  postWarning,
  postWound,
  postWoundCheck,
  putContact,
  putDoctorElsewhere,
  putPhoto,
  replyToReferral,
  stopReferral,
  stopWarning,
  takeBackConsent,
} from '../controllers/hospital/patientRecord.controller.js';
import { getPatientTasks } from '../controllers/hospital/task.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';
import { receiveDocument } from '../middleware/upload.js';

/**
 * One patient's record. Mounted at /api/hospital/records, behind its guards. Which
 * patients a person may open is decided in patientAccess.service.js.
 */
const router = Router();
for (const name of ['patientId', 'contactId', 'paperId', 'allergyId', 'vaccinationId', 'warningId', 'consentId', 'woundId', 'checkId', 'problemId', 'referralId', 'elsewhereId']) {
  router.param(name, idParam);
}

router.use(requirePermission('record:view'));
router.get('/', getRecords);
router.get('/:patientId', getRecord);
router.get('/:patientId/tasks', getPatientTasks);

// Everyone who may open it: the photo, whom to call, and papers
router.get('/:patientId/photo', getPhoto);
router.put('/:patientId/photo', receiveDocument, putPhoto);
router.delete('/:patientId/photo', deletePhoto);
router.post('/:patientId/contacts', postContact);
router.put('/:patientId/contacts/:contactId', putContact);
router.delete('/:patientId/contacts/:contactId', deleteContact);
router.post('/:patientId/papers', receiveDocument, postPaper);
router.get('/:patientId/papers/:paperId', getPaper);
router.delete('/:patientId/papers/:paperId', deletePaper);

// Nurses and doctors
const bedside = requirePermission('vitals:record');
router.post('/:patientId/allergies', bedside, postAllergy);
router.delete('/:patientId/allergies/:allergyId', bedside, deleteAllergy);
router.post('/:patientId/doctors', bedside, postDoctorElsewhere);
router.put('/:patientId/doctors/:elsewhereId', bedside, putDoctorElsewhere);
router.delete('/:patientId/doctors/:elsewhereId', bedside, deleteDoctorElsewhere);
router.post('/:patientId/vaccinations', bedside, postVaccination);
router.post('/:patientId/vaccinations/:vaccinationId/remove', bedside, dropVaccination);
router.post('/:patientId/warnings', bedside, postWarning);
router.post('/:patientId/warnings/:warningId/end', bedside, stopWarning);
router.post('/:patientId/consents', bedside, postConsent);
router.post('/:patientId/consents/:consentId/withdraw', bedside, takeBackConsent);
router.post('/:patientId/wounds', bedside, postWound);
router.post('/:patientId/wounds/:woundId/checks', bedside, receiveDocument, postWoundCheck);
router.get('/:patientId/wounds/:woundId/checks/:checkId/photo', bedside, getWoundPhoto);
router.post('/:patientId/wounds/:woundId/close', bedside, endWound);

// Doctors
const doctorOnly = requirePermission('consultation:write');
router.post('/:patientId/problems', doctorOnly, postProblem);
router.post('/:patientId/problems/:problemId/close', doctorOnly, endProblem);
router.post('/:patientId/resuscitation', doctorOnly, postResuscitation);
router.post('/:patientId/death', doctorOnly, postDeath);
router.post('/:patientId/death/cancel', doctorOnly, dropDeath);
router.post('/:patientId/referrals', doctorOnly, postReferral);
router.post('/:patientId/referrals/:referralId/answer', doctorOnly, replyToReferral);
router.post('/:patientId/referrals/:referralId/cancel', doctorOnly, stopReferral);

export default router;
