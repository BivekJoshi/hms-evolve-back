import { Router } from 'express';
import {
  book,
  cancel,
  complete,
  getAppointment,
  getAppointments,
  noShow,
  reschedule,
} from '../controllers/hospital/appointment.controller.js';
import { askForBed } from '../controllers/hospital/admission.controller.js';
import { getAudit } from '../controllers/hospital/audit.controller.js';
import { addBill, getBillingOptions, getBills, getOneBill, putLineDoctor, refund } from '../controllers/hospital/bill.controller.js';
import { addService, editService, getServices } from '../controllers/hospital/priceList.controller.js';
import { getColleagues, getReferrals } from '../controllers/hospital/patientRecord.controller.js';
import { addTaxRule, editTaxRule, getTaxRules } from '../controllers/hospital/taxRule.controller.js';
import { checkInPatient, getTicket, giveToDoctor, walkIn } from '../controllers/hospital/checkIn.controller.js';
import { addDepartment, editDepartment, getDepartments } from '../controllers/hospital/department.controller.js';
import { getDeposits, getPatientDeposit, payInDeposit, payOutDeposit } from '../controllers/hospital/deposit.controller.js';
import {
  addDoctorTimeOff,
  deleteDoctorTimeOff,
  editDoctor,
  getDoctors,
  getOneDoctor,
  getSlots,
} from '../controllers/hospital/doctor.controller.js';
import { getOverview } from '../controllers/hospital/hospital.controller.js';
import {
  addInsurer,
  addPatientInsurance,
  deletePatientInsurance,
  editInsurer,
  editPatientInsurance,
  getInsurance,
  getInsurers,
  turnInsurer,
  uploadCard,
  viewCard,
} from '../controllers/hospital/insurance.controller.js';
import {
  addMyBankAccount,
  chooseMyPlan,
  deleteMyBankAccount,
  deleteMyDocument,
  getMyKyb,
  saveMyKyb,
  submitMyKyb,
  updateMyBankAccount,
  uploadMyDocument,
  viewMyDocument,
} from '../controllers/hospital/kyb.controller.js';
import { cancelFromVisit as cancelImaging, orderFromVisit as orderImaging } from '../controllers/hospital/imaging.controller.js';
import { cancelFromVisit, orderFromVisit } from '../controllers/hospital/labOrder.controller.js';
import { deleteLogo, editLetterhead, getLetterhead, putLogo, viewLogo } from '../controllers/hospital/letterhead.controller.js';
import { getPregnancies } from '../controllers/hospital/maternity.controller.js';
import { getNotices, getUnread, markRead } from '../controllers/hospital/notice.controller.js';
import { addPatient, editPatient, getFollowUps, getOnePatient, getPatients } from '../controllers/hospital/patient.controller.js';
import { addTemplate, checkForVisit, dropTemplate, getTemplates } from '../controllers/hospital/prescribing.controller.js';
import { callNext, callPatient, getWaitingRoom, turnOffBoard, turnOnBoard } from '../controllers/hospital/queue.controller.js';
import { addCall, getCalls, getReminders } from '../controllers/hospital/reminder.controller.js';
import { getBedReport, getDepositReport, getEmergencyReport, getIncome, getMedicineReport, getTheatreReport, getWaitingReport } from '../controllers/hospital/report.controller.js';
import { addStaff, dropStaffTwoStep, editStaff, getStaff, getStaffAccess, signStaffOut } from '../controllers/hospital/staff.controller.js';
import {
  addConsultationNote,
  addPatientAllergy,
  addVitals,
  deletePatientAllergy,
  getVisit,
  putConsultation,
} from '../controllers/hospital/visit.controller.js';
import { getHandovers, getNurses, getWardBoard, handOverWard, takeOverWard } from '../controllers/hospital/wardChart.controller.js';
import { addWard, addWardBeds, editBed, editWard, getWards } from '../controllers/hospital/ward.controller.js';
import { getLimits, getWarnings, putLimits } from '../controllers/hospital/warningLimit.controller.js';
import { audit } from '../middleware/audit.js';
import { requireAuth, requireHospital, requirePermission } from '../middleware/auth.js';
import { clockGate } from '../middleware/clockGate.js';
import { idParam } from '../middleware/idParam.js';
import { kybGate } from '../middleware/kybGate.js';
import { receiveDocument } from '../middleware/upload.js';
import admissionRoutes from './admission.routes.js';
import certificateRoutes from './certificate.routes.js';
import imagingRoutes from './imaging.routes.js';
import labRoutes from './lab.routes.js';
import bloodRoutes from './blood.routes.js';
import complaintRoutes from './complaint.routes.js';
import cleaningRoutes from './cleaning.routes.js';
import equipmentRoutes from './equipment.routes.js';
import ambulanceRoutes from './ambulance.routes.js';
import emergencyRoutes from './emergency.routes.js';
import figuresRoutes from './figures.routes.js';
import incidentRoutes from './incident.routes.js';
import mealRoutes from './meal.routes.js';
import packageRoutes from './package.routes.js';
import storeRoutes from './store.routes.js';
import licenceRoutes from './licence.routes.js';
import listRoutes from './list.routes.js';
import pharmacyRoutes from './pharmacy.routes.js';
import purchasingRoutes from './purchasing.routes.js';
import recordRoutes from './record.routes.js';
import taskRoutes from './task.routes.js';
import accountsRoutes from './accounts.routes.js';
import hrRoutes from './hr.routes.js';
import theatreRoutes from './theatre.routes.js';
import websiteRoutes from './website.routes.js';

/** Routes for a signed-in hospital account. Mounted at /api/hospital. */
const router = Router();

router.use(requireAuth, requireHospital);
for (const name of ['documentId', 'accountId', 'staffId', 'departmentId', 'doctorId', 'timeOffId', 'patientId', 'appointmentId', 'taxRuleId', 'serviceId', 'billId', 'billLineId', 'allergyId', 'orderId', 'imagingOrderId', 'wardId', 'bedId', 'insurerId', 'insuranceId', 'templateId', 'handoverId']) {
  router.param(name, idParam);
}

// KYB: the hospital admin fills it in. Reachable before verification, by design.
router.use('/kyb', requirePermission('kyb:manage'));
router.get('/kyb', getMyKyb);
router.put('/kyb', saveMyKyb);
router.post('/kyb/submit', submitMyKyb);
router.post('/kyb/documents', receiveDocument, uploadMyDocument);
router.get('/kyb/documents/:documentId/file', viewMyDocument);
router.delete('/kyb/documents/:documentId', deleteMyDocument);
router.post('/kyb/bank-accounts', addMyBankAccount);
router.put('/kyb/bank-accounts/:accountId', updateMyBankAccount);
router.delete('/kyb/bank-accounts/:accountId', deleteMyBankAccount);
router.put('/kyb/plan', chooseMyPlan);

// Everything else needs a verified (ACTIVE) hospital.
router.use(kybGate);
router.use(clockGate);
router.use(audit);

// For everyone who works here
router.get('/notifications', getNotices);
router.get('/notifications/unread', getUnread);
router.post('/notifications/read', markRead);
router.use('/tasks', taskRoutes);

// Patients to phone
router.get('/reminders', requirePermission('appointment:book'), getReminders);
router.get('/reminders/calls', requirePermission('appointment:book'), getCalls);
router.post('/reminders', requirePermission('appointment:book'), addCall);

router.get('/audit', requirePermission('audit:view'), getAudit);
router.use('/lists', listRoutes);

router.get('/overview', requirePermission('dashboard:view'), getOverview);

// Staff accounts
router.use('/staff', requirePermission('staff:manage'));
router.get('/staff', getStaff);
router.post('/staff', addStaff);
router.patch('/staff/:staffId', editStaff);
router.get('/staff/:staffId/access', getStaffAccess);
router.delete('/staff/:staffId/sessions', signStaffOut);
router.delete('/staff/:staffId/two-step', dropStaffTwoStep);

// What is printed at the top of every paper
router.get('/logo', viewLogo);
router.use('/letterhead', requirePermission('letterhead:manage'));
router.get('/letterhead', getLetterhead);
router.put('/letterhead', editLetterhead);
router.put('/letterhead/logo', receiveDocument, putLogo);
router.delete('/letterhead/logo', deleteLogo);

// Departments
router.use('/departments', requirePermission('department:manage'));
router.get('/departments', getDepartments);
router.post('/departments', addDepartment);
router.patch('/departments/:departmentId', editDepartment);

// Doctors and when they see patients
router.get('/doctors', requirePermission('doctor:view'), getDoctors);
router.get('/doctors/:doctorId', requirePermission('doctor:view'), getOneDoctor);
router.get('/doctors/:doctorId/slots', requirePermission('doctor:view'), getSlots);
router.put('/doctors/:doctorId', requirePermission('doctor:manage'), editDoctor);
router.post('/doctors/:doctorId/time-off', requirePermission('doctor:manage'), addDoctorTimeOff);
router.delete('/doctors/:doctorId/time-off/:timeOffId', requirePermission('doctor:manage'), deleteDoctorTimeOff);

// The waiting-room screen
router.use('/waiting-room', requirePermission('doctor:manage'));
router.get('/waiting-room', getWaitingRoom);
router.post('/waiting-room', turnOnBoard);
router.delete('/waiting-room', turnOffBoard);

// Patients
router.use('/patients', requirePermission('patient:manage'));
router.get('/patients', getPatients);
router.post('/patients', addPatient);
router.get('/patients/:patientId', getOnePatient);
router.put('/patients/:patientId', editPatient);
router.get('/patients/:patientId/follow-ups', getFollowUps);
router.get('/patients/:patientId/insurance', getInsurance);
router.post('/patients/:patientId/insurance', addPatientInsurance);
router.put('/patients/:patientId/insurance/:insuranceId', editPatientInsurance);
router.delete('/patients/:patientId/insurance/:insuranceId', deletePatientInsurance);
router.post('/patients/:patientId/insurance/:insuranceId/card', receiveDocument, uploadCard);
router.get('/patients/:patientId/insurance/:insuranceId/card', viewCard);

// Referrals, as the lists people work through; each one is in the patient's record (record.routes.js)
router.get('/referrals', requirePermission('referral:view'), getReferrals);
router.get('/referrals/doctors', requirePermission('consultation:write'), getColleagues);

// Insurers, set up by the admin
router.use('/insurers', requirePermission('insurer:manage'));
router.get('/insurers', getInsurers);
router.post('/insurers', addInsurer);
router.put('/insurers/:insurerId', editInsurer);
router.patch('/insurers/:insurerId', turnInsurer);

// Appointments
const bookingDesk = requirePermission('appointment:book');
router.get('/appointments', requirePermission('appointment:view'), getAppointments);
router.post('/appointments', bookingDesk, book);
router.post('/appointments/walk-in', bookingDesk, requirePermission('appointment:check-in'), walkIn);
router.get('/appointments/:appointmentId', requirePermission('appointment:view'), getAppointment);
router.post('/appointments/:appointmentId/reschedule', bookingDesk, reschedule);
router.post('/appointments/:appointmentId/cancel', bookingDesk, cancel);
router.post('/appointments/:appointmentId/no-show', bookingDesk, noShow);
router.post('/appointments/:appointmentId/check-in', requirePermission('appointment:check-in'), checkInPatient);
router.post('/appointments/:appointmentId/change-doctor', bookingDesk, requirePermission('appointment:check-in'), giveToDoctor);
router.post('/appointments/call-next', requirePermission('appointment:complete'), callNext);
router.post('/appointments/:appointmentId/call', requirePermission('appointment:complete'), callPatient);
router.post('/appointments/:appointmentId/complete', requirePermission('appointment:complete'), complete);

// The medical side of a visit: readings and allergies for nurses and doctors, the rest for the doctor
const bedside = requirePermission('vitals:record');
const doctorOnly = requirePermission('consultation:write');
router.get('/appointments/:appointmentId/visit', bedside, getVisit);
router.post('/appointments/:appointmentId/vitals', bedside, addVitals);
router.post('/appointments/:appointmentId/allergies', bedside, addPatientAllergy);
router.delete('/appointments/:appointmentId/allergies/:allergyId', bedside, deletePatientAllergy);
router.post('/appointments/:appointmentId/check-medicines', doctorOnly, checkForVisit);
router.put('/appointments/:appointmentId/consultation', doctorOnly, putConsultation);
router.post('/appointments/:appointmentId/consultation/notes', doctorOnly, addConsultationNote);
router.post('/appointments/:appointmentId/lab-orders', doctorOnly, orderFromVisit);
router.post('/appointments/:appointmentId/lab-orders/:orderId/cancel', doctorOnly, cancelFromVisit);
router.post('/appointments/:appointmentId/imaging-orders', doctorOnly, orderImaging);
router.post('/appointments/:appointmentId/imaging-orders/:imagingOrderId/cancel', doctorOnly, cancelImaging);
router.post('/appointments/:appointmentId/admission', doctorOnly, askForBed);

// Notes a doctor writes often
router.get('/note-templates', doctorOnly, getTemplates);
router.post('/note-templates', doctorOnly, addTemplate);
router.delete('/note-templates/:templateId', doctorOnly, dropTemplate);

// Tax rules and the price list, set up by the admin
router.use(['/tax-rules', '/services'], requirePermission('billing:setup'));
router.get('/tax-rules', getTaxRules);
router.post('/tax-rules', addTaxRule);
router.patch('/tax-rules/:taxRuleId', editTaxRule);
router.get('/services', getServices);
router.post('/services', addService);
router.patch('/services/:serviceId', editService);

// Bills and refunds
router.get('/billing-options', requirePermission('bill:create', 'pharmacy:dispense', 'admission:charge', 'payroll:manage'), getBillingOptions);
router.get('/bills', requirePermission('bill:view'), getBills);
router.post('/bills', requirePermission('bill:create'), addBill);
router.get('/bills/:billId', requirePermission('bill:view'), getOneBill);
// Who carried a service out: whoever takes payments, or works out the pay
router.put('/bills/:billId/lines/:billLineId/doctor', requirePermission('bill:view'), requirePermission('bill:create', 'payroll:manage'), putLineDoctor);
router.post('/bills/:billId/refund', requirePermission('bill:refund'), refund);

// Money patients pay in advance
router.get('/deposits', requirePermission('deposit:view'), getDeposits);
router.get('/deposits/:patientId', requirePermission('deposit:view'), getPatientDeposit);
router.post('/deposits/:patientId', requirePermission('deposit:view'), requirePermission('bill:create'), payInDeposit);
router.post('/deposits/:patientId/give-back', requirePermission('deposit:view'), requirePermission('bill:refund'), payOutDeposit);

// Wards and beds
const wardSetup = requirePermission('ward:manage');
router.get('/wards', requirePermission('ward:manage', 'admission:manage'), getWards);
router.post('/wards', wardSetup, addWard);
router.patch('/wards/:wardId', wardSetup, editWard);
router.post('/wards/:wardId/beds', wardSetup, addWardBeds);
router.patch('/beds/:bedId', wardSetup, editBed);

// Everyone in the hospital now, for the nurses and doctors of a shift
const onWard = requirePermission('vitals:record');
router.get('/ward-board', onWard, getWardBoard);
router.get('/ward-board/nurses', onWard, getNurses);
router.post('/ward-board/handovers', onWard, handOverWard);
router.post('/ward-board/handovers/:handoverId/take', onWard, takeOverWard);
router.get('/wards/:wardId/handovers', onWard, getHandovers);

// Pregnancies being followed; each one is in the patient's record
router.get('/maternity', onWard, getPregnancies);

// Hospital stays, pharmacy, laboratory and radiology
router.use('/records', recordRoutes);
router.use('/certificates', certificateRoutes);
router.use('/admissions', admissionRoutes);
router.use('/pharmacy', pharmacyRoutes);
router.use('/theatre', theatreRoutes);
router.use('/hr', hrRoutes);
router.use('/licences', licenceRoutes);
router.use('/equipment', equipmentRoutes);
router.use('/emergency', emergencyRoutes);
router.use('/ambulances', ambulanceRoutes);
router.use('/blood', bloodRoutes);
router.use('/incidents', incidentRoutes);
router.use('/complaints', complaintRoutes);
router.use('/store', storeRoutes);
router.use('/cleaning', cleaningRoutes);
router.use('/meals', mealRoutes);
router.use('/packages', packageRoutes);
router.use('/accounts', accountsRoutes);
router.use('/website', websiteRoutes);
router.use('/purchasing', purchasingRoutes);
router.use('/lab', labRoutes);
router.use('/imaging', imagingRoutes);

// Reports
router.use('/reports', requirePermission('report:view'));
router.get('/reports/income', getIncome);
router.get('/reports/deposits', getDepositReport);
router.get('/reports/beds', getBedReport);
router.get('/reports/medicines', getMedicineReport);
router.get('/reports/theatre', getTheatreReport);
router.get('/reports/waiting', getWaitingReport);
router.get('/reports/emergency', getEmergencyReport);

// The whole hospital in one month, by age and sex
router.use('/figures', figuresRoutes);

// Limits the admin sets, and which of them are passed now
router.get('/warnings', requirePermission('dashboard:view'), getWarnings);
router.use('/limits', requirePermission('limit:manage'));
router.get('/limits', getLimits);
router.put('/limits', putLimits);

// Tickets
router.get('/tickets/:code', requirePermission('appointment:check-in'), getTicket);

export default router;
