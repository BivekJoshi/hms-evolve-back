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
    'department:manage',
    'doctor:view',
    'doctor:manage',
    'patient:manage',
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
    'lab:tests', // the list of tests
    'lab:view',
    'lab:order',
    'report:view',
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
  DOCTOR: ['dashboard:view', 'appointment:view', 'appointment:complete', 'vitals:record', 'consultation:write', 'medicine:view', 'lab:order', 'admission:view'],
  NURSE: ['dashboard:view', 'appointment:view', 'vitals:record', 'admission:view', 'admission:charge'], // and allergies
  RECEPTIONIST: [
    'dashboard:view',
    'doctor:view',
    'patient:manage',
    'appointment:view',
    'appointment:book',
    'appointment:check-in',
    'appointment:complete',
    'bill:create',
    'bill:view',
    'lab:view', // orders to be paid; test names only for those the desk made (labOrder.service.js)
    'lab:order',
    'deposit:view',
    'admission:view',
    'admission:manage',
    'admission:charge',
    'admission:account',
  ],
  // Pharmacists see prescriptions, allergies and weight, not the doctor's notes
  // (pharmacy.service.js).
  PHARMACIST: ['dashboard:view', 'medicine:view', 'medicine:manage', 'pharmacy:dispense', 'bill:view', 'admission:view'],
  LAB_TECHNICIAN: ['dashboard:view', 'lab:tests', 'lab:view', 'lab:work'],
  ACCOUNTANT: ['dashboard:view', 'report:view', 'bill:view', 'bill:refund', 'deposit:view', 'admission:view', 'admission:account'],
  STAFF: ['dashboard:view'],
};

/** The role's permission codes; none for a role not listed above. */
export const permissionsOf = (role) => ROLE_PERMISSIONS[role] ?? [];
