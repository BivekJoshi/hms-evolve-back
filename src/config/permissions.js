/**
 * What each role may do. The one place to change it: routes check these codes
 * (middleware/auth.js), and the frontend receives the user's own list with the
 * session, so its menu and pages follow without another request.
 *
 * A new feature adds its codes here and to the roles that should have them.
 */
const ROLE_PERMISSIONS = {
  SUPER_ADMIN: ['verification:review', 'plan:manage', 'demo:answer'],
  ADMIN: [
    'dashboard:view',
    'kyb:manage',
    'staff:manage',
    'letterhead:manage',
    'website:manage', // the hospital's own web page: what it says, questions, testimonials, its address
    'audit:view', // who signed in, changed what, and opened whose record
    'hr:manage', // jobs, salaries, leave, roster and attendance
    'payroll:manage', // working out and paying salaries
    'department:manage',
    'doctor:view',
    'doctor:manage',
    'patient:manage',
    'record:view', // the page of one patient: without 'vitals:record' only contacts, papers and visits
    'referral:view', // doctors: to and from them. The desk: those to book, without the reason
    'appointment:view',
    'appointment:book', // also reschedule, cancel and no-show
    'appointment:check-in',
    'appointment:complete',
    'bill:create', // take payments
    'bill:discount',
    'bill:view',
    'bill:refund',
    'billing:setup', // price list and tax rules
    'medicine:view',
    'medicine:manage', // the medicine list and its stock
    'licence:manage', // the hospital's own licences, and when they run out
    'equipment:view', // the register, and saying that something is broken
    'equipment:manage', // adding to it, services, calibrations and repairs
    'controlled:allow', // whether controlled medicines are given out here
    'purchase:view', // suppliers, orders, deliveries and what is owed
    'purchase:manage', // ordering, and taking deliveries into stock
    'supplier:pay',
    'lab:tests', // the list of tests
    'lab:view',
    'lab:order',
    'imaging:studies', // the list of X-rays and scans
    'imaging:view',
    'imaging:order',
    'theatre:setup', // the operating rooms
    'report:view',
    'limit:manage', // when the dashboard warns: long waits, full beds, a slow lab
    'accounts:manage', // the books: expenses, journal, statements, cash counts and closing
    'accounts:reopen', // opening a closed month again
    'insurer:manage', // a patient's own insurance needs patient:manage
    'ward:manage', // wards, beds and their prices
    'deposit:view', // paying in needs bill:create, giving back bill:refund
    'admission:view',
    'admission:manage', // a bed, moving, and the final bill
    'admission:charge', // services onto a stay's account
    'admission:account', // what a stay has come to
  ],
  // A doctor sees only their own appointments (appointment.service.js), and so
  // only the medical records of patients who come to them. Nobody else reads
  // consultations: not the front desk, and not the hospital's admin.
  // Anyone who is admitted can be opened by every doctor (admissionView.service.js).
  DOCTOR: ['dashboard:view', 'equipment:view', 'record:view', 'referral:view', 'appointment:view', 'appointment:complete', 'vitals:record', 'consultation:write', 'medicine:view', 'lab:order', 'imaging:order', 'admission:view', 'surgery:view', 'surgery:plan', 'surgery:work'],
  NURSE: ['dashboard:view', 'equipment:view', 'record:view', 'appointment:view', 'vitals:record', 'admission:view', 'admission:charge', 'surgery:view', 'surgery:work'], // and allergies
  RECEPTIONIST: [
    'dashboard:view',
    'equipment:view',
    'doctor:view',
    'patient:manage',
    'record:view',
    'referral:view',
    'appointment:view',
    'appointment:book',
    'appointment:check-in',
    'appointment:complete',
    'bill:create',
    'bill:view',
    'lab:view', // orders to be paid; test names only for those the desk made (labOrder.service.js)
    'lab:order',
    'imaging:view', // the same for X-rays and scans
    'imaging:order',
    'deposit:view',
    'admission:view',
    'admission:manage',
    'admission:charge',
    'admission:account',
  ],
  // Pharmacists see prescriptions, allergies and weight, not the doctor's notes
  // (pharmacy.service.js).
  PHARMACIST: ['dashboard:view', 'equipment:view', 'medicine:view', 'medicine:manage', 'pharmacy:dispense', 'safety:review', 'purchase:view', 'purchase:manage', 'bill:view', 'admission:view'],
  LAB_TECHNICIAN: ['dashboard:view', 'equipment:view', 'lab:tests', 'lab:view', 'lab:work'],
  RADIOGRAPHER: ['dashboard:view', 'equipment:view', 'imaging:studies', 'imaging:view', 'imaging:work'], // takes the pictures, writes the reports
  ACCOUNTANT: ['dashboard:view', 'report:view', 'accounts:manage', 'payroll:manage', 'purchase:view', 'supplier:pay', 'bill:view', 'bill:refund', 'deposit:view', 'admission:view', 'admission:account'],
  STAFF: ['dashboard:view', 'equipment:view'],
};

/** The role's permission codes; none for a role not listed above. */
export const permissionsOf = (role) => ROLE_PERMISSIONS[role] ?? [];
