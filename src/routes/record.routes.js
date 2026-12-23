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
  getRecordFilters,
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
import * as blood from '../controllers/hospital/blood.controller.js';
import * as chart from '../controllers/hospital/patientChart.controller.js';
import * as maternity from '../controllers/hospital/maternity.controller.js';
import { getPatientTasks } from '../controllers/hospital/task.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';
import { witnessLimiter } from '../middleware/rateLimit.js';
import { receiveDocument } from '../middleware/upload.js';

/**
 * One patient's record. Mounted at /api/hospital/records, behind its guards. Which
 * patients a person may open is decided in patientAccess.service.js.
 */
const router = Router();
for (const name of ['patientId', 'contactId', 'paperId', 'allergyId', 'vaccinationId', 'warningId', 'consentId', 'woundId', 'checkId', 'problemId', 'referralId', 'elsewhereId', 'vitalsId', 'planId', 'prescribedId', 'orderId', 'bloodRequestId', 'matchId', 'pregnancyId', 'pregnancyCheckId', 'labourReadingId', 'birthId', 'babyId', 'certificateId']) {
  router.param(name, idParam);
}

router.use(requirePermission('record:view'));
router.get('/', getRecords);
router.get('/filters', getRecordFilters);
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
router.get('/:patientId/timeline', chart.getTimeline);
router.get('/:patientId/stays', requirePermission('admission:view'), chart.getStays);
router.get('/:patientId/certificates', maternity.getCertificatesOf); // of most of them the desk sees only that they exist
router.get('/:patientId/bills', requirePermission('bill:view'), chart.getBillsOf);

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
router.get('/:patientId/readings', bedside, chart.getReadings);
router.post('/:patientId/readings', bedside, chart.postReadings);
router.post('/:patientId/readings/:vitalsId/correct', bedside, chart.fixReadings);
router.get('/:patientId/care-plans', bedside, chart.getPlans);
router.post('/:patientId/care-plans', bedside, chart.postPlan);
router.post('/:patientId/care-plans/:planId/entries', bedside, chart.postPlanEntry);
router.post('/:patientId/care-plans/:planId/end', bedside, chart.finishPlan);
router.get('/:patientId/notes', bedside, chart.getNotes);
router.post('/:patientId/notes', bedside, chart.postNote);
router.get('/:patientId/medicines', bedside, chart.getPrescribed);
router.get('/:patientId/doses', bedside, chart.getDoses);
router.get('/:patientId/diet', bedside, chart.getDiets);
router.post('/:patientId/diet', bedside, chart.postDiet);

// Pregnancy and birth: nurses and doctors
router.get('/:patientId/maternity', bedside, maternity.getMaternity);
router.post('/:patientId/maternity', bedside, maternity.postPregnancy);
router.post('/:patientId/maternity/:pregnancyId/facts', bedside, maternity.postFacts);
router.post('/:patientId/maternity/:pregnancyId/checks', bedside, maternity.postCheck);
router.post('/:patientId/maternity/:pregnancyId/checks/:pregnancyCheckId/cancel', bedside, maternity.dropCheck);
router.post('/:patientId/maternity/:pregnancyId/labour', bedside, maternity.postLabour);
router.post('/:patientId/maternity/:pregnancyId/labour/:labourReadingId/cancel', bedside, maternity.dropLabour);
router.post('/:patientId/maternity/:pregnancyId/births', bedside, maternity.postBirth);
router.post('/:patientId/maternity/:pregnancyId/births/:birthId/correct', bedside, maternity.fixBirth);
router.post('/:patientId/maternity/:pregnancyId/births/:birthId/cancel', bedside, maternity.dropBirth);
router.post('/:patientId/maternity/:pregnancyId/end', bedside, maternity.finishPregnancy);
router.post('/:patientId/maternity/:pregnancyId/reopen', bedside, maternity.goOn);
router.post('/:patientId/babies/:babyId/register', bedside, maternity.postBabyPatient);
router.post('/:patientId/babies/:babyId/notes', bedside, maternity.postBabyNote);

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
router.post('/:patientId/certificates', doctorOnly, maternity.postCertificate);
router.post('/:patientId/certificates/:certificateId/cancel', doctorOnly, maternity.dropCertificate);
router.post('/:patientId/medicines/:prescribedId/stop', doctorOnly, chart.stopMedicine);
router.get('/:patientId/lab-orders', doctorOnly, chart.getTests);
router.post('/:patientId/lab-orders', doctorOnly, chart.postTests);
router.post('/:patientId/lab-orders/:orderId/cancel', doctorOnly, chart.dropTests);
router.get('/:patientId/imaging-orders', doctorOnly, chart.getScans);
router.post('/:patientId/imaging-orders', doctorOnly, chart.postScans);
router.post('/:patientId/imaging-orders/:orderId/cancel', doctorOnly, chart.dropScans);

// Blood: doctors ask, nurses and doctors give
const givesBlood = requirePermission('blood:give');
const asksForBlood = requirePermission('blood:ask');
router.get('/:patientId/blood', givesBlood, blood.getBlood);
router.post('/:patientId/blood/requests', asksForBlood, blood.askForBlood);
router.get('/:patientId/blood/requests/:bloodRequestId/units', asksForBlood, blood.getFitting);
router.post('/:patientId/blood/requests/:bloodRequestId/decisions', asksForBlood, blood.decide);
router.post('/:patientId/blood/requests/:bloodRequestId/release', asksForBlood, blood.takeAtOnce);
router.post('/:patientId/blood/requests/:bloodRequestId/cancel', asksForBlood, blood.cancelAsked);
router.post('/:patientId/blood/units/:matchId/start', givesBlood, witnessLimiter, blood.startBlood);
router.post('/:patientId/blood/units/:matchId/readings', givesBlood, blood.readDuring);
router.post('/:patientId/blood/units/:matchId/end', givesBlood, blood.endBlood);
router.post('/:patientId/blood/units/:matchId/reaction', givesBlood, blood.reportReaction);

export default router;
