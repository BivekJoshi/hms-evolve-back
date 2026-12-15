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
import { addBill, getBillingOptions, getBills, getOneBill, refund } from '../controllers/hospital/bill.controller.js';
import { addService, editService, getServices } from '../controllers/hospital/priceList.controller.js';
import { addTaxRule, editTaxRule, getTaxRules } from '../controllers/hospital/taxRule.controller.js';
import { checkInPatient, getTicket, walkIn } from '../controllers/hospital/checkIn.controller.js';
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
import { cancelFromVisit, orderFromVisit } from '../controllers/hospital/labOrder.controller.js';
import { addPatient, editPatient, getOnePatient, getPatients } from '../controllers/hospital/patient.controller.js';
import { getBedReport, getDepositReport, getIncome, getMedicineReport } from '../controllers/hospital/report.controller.js';
import { addStaff, editStaff, getStaff } from '../controllers/hospital/staff.controller.js';
import {
  addConsultationNote,
  addPatientAllergy,
  addVitals,
  deletePatientAllergy,
  getVisit,
  putConsultation,
} from '../controllers/hospital/visit.controller.js';
import { addWard, addWardBeds, editBed, editWard, getWards } from '../controllers/hospital/ward.controller.js';
import { requireAuth, requireHospital, requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';
import { kybGate } from '../middleware/kybGate.js';
import { receiveDocument } from '../middleware/upload.js';
import admissionRoutes from './admission.routes.js';
import labRoutes from './lab.routes.js';
import pharmacyRoutes from './pharmacy.routes.js';

/** Routes for a signed-in hospital account. Mounted at /api/hospital. */
const router = Router();

router.use(requireAuth, requireHospital);
for (const name of ['documentId', 'accountId', 'staffId', 'departmentId', 'doctorId', 'timeOffId', 'patientId', 'appointmentId', 'taxRuleId', 'serviceId', 'billId', 'allergyId', 'orderId', 'wardId', 'bedId', 'insurerId', 'insuranceId']) {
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
router.get('/overview', requirePermission('dashboard:view'), getOverview);

// Staff accounts
router.use('/staff', requirePermission('staff:manage'));
router.get('/staff', getStaff);
router.post('/staff', addStaff);
router.patch('/staff/:staffId', editStaff);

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

// Patients
router.use('/patients', requirePermission('patient:manage'));
router.get('/patients', getPatients);
router.post('/patients', addPatient);
router.get('/patients/:patientId', getOnePatient);
router.put('/patients/:patientId', editPatient);
router.get('/patients/:patientId/insurance', getInsurance);
router.post('/patients/:patientId/insurance', addPatientInsurance);
router.put('/patients/:patientId/insurance/:insuranceId', editPatientInsurance);
router.delete('/patients/:patientId/insurance/:insuranceId', deletePatientInsurance);
router.post('/patients/:patientId/insurance/:insuranceId/card', receiveDocument, uploadCard);
router.get('/patients/:patientId/insurance/:insuranceId/card', viewCard);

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
router.post('/appointments/:appointmentId/complete', requirePermission('appointment:complete'), complete);

// The medical side of a visit: readings and allergies for nurses and doctors, the rest for the doctor
const bedside = requirePermission('vitals:record');
const doctorOnly = requirePermission('consultation:write');
router.get('/appointments/:appointmentId/visit', bedside, getVisit);
router.post('/appointments/:appointmentId/vitals', bedside, addVitals);
router.post('/appointments/:appointmentId/allergies', bedside, addPatientAllergy);
router.delete('/appointments/:appointmentId/allergies/:allergyId', bedside, deletePatientAllergy);
router.put('/appointments/:appointmentId/consultation', doctorOnly, putConsultation);
router.post('/appointments/:appointmentId/consultation/notes', doctorOnly, addConsultationNote);
router.post('/appointments/:appointmentId/lab-orders', doctorOnly, orderFromVisit);
router.post('/appointments/:appointmentId/lab-orders/:orderId/cancel', doctorOnly, cancelFromVisit);
router.post('/appointments/:appointmentId/admission', doctorOnly, askForBed);

// Tax rules and the price list, set up by the admin
router.use(['/tax-rules', '/services'], requirePermission('billing:setup'));
router.get('/tax-rules', getTaxRules);
router.post('/tax-rules', addTaxRule);
router.patch('/tax-rules/:taxRuleId', editTaxRule);
router.get('/services', getServices);
router.post('/services', addService);
router.patch('/services/:serviceId', editService);

// Bills and refunds
router.get('/billing-options', requirePermission('bill:create', 'pharmacy:dispense', 'admission:charge'), getBillingOptions);
router.get('/bills', requirePermission('bill:view'), getBills);
router.post('/bills', requirePermission('bill:create'), addBill);
router.get('/bills/:billId', requirePermission('bill:view'), getOneBill);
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

// Hospital stays, pharmacy and laboratory
router.use('/admissions', admissionRoutes);
router.use('/pharmacy', pharmacyRoutes);
router.use('/lab', labRoutes);

// Reports
router.use('/reports', requirePermission('report:view'));
router.get('/reports/income', getIncome);
router.get('/reports/deposits', getDepositReport);
router.get('/reports/beds', getBedReport);
router.get('/reports/medicines', getMedicineReport);

// Tickets
router.get('/tickets/:code', requirePermission('appointment:check-in'), getTicket);

export default router;
