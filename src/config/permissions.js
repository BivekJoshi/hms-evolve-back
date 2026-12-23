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
    'list:transfer', // bringing whole lists in from a file, and taking them out as one
    'audit:view', // who signed in, changed what, and opened whose record
    'hr:manage', // jobs, salaries, leave, roster and attendance
    'payroll:manage', // working out and paying salaries
    'department:manage',
    'doctor:view',
    'doctor:manage',
    'patient:manage',
    'record:view', // the page of one patient: without 'vitals:record' only contacts, papers and visits
    'emergency:view', // who is in the emergency department: the medical part only with 'vitals:record'
    'emergency:arrive', // writing down an arrival, and who an unknown patient is
    'emergency:setup', // the target minutes, the fee and the places
    'ambulance:view',
    'ambulance:trips', // calls, and whether a vehicle can go out
    'ambulance:manage', // the vehicles
    'referral:view', // doctors: to and from them. The desk: those to book, without the reason
    'appointment:view',
    'appointment:book', // also reschedule, cancel and no-show
    'appointment:check-in',
    'appointment:complete',
    'bill:create', // take payments
    'bill:discount',
    'bill:view',
    'bill:refund',
    'billing:setup', // price list, tax rules and check-up packages
    'package:view', // who bought a check-up package, and how far it is
    'package:sell',
    'medicine:view',
    'medicine:manage', // the medicine list and its stock
    'licence:manage', // the hospital's own licences, and when they run out
    'equipment:view', // the register, and saying that something is broken
    'equipment:manage', // adding to it, services, calibrations and repairs
    'controlled:allow', // whether controlled medicines are given out here
    'purchase:view', // suppliers, orders, deliveries and what is owed
    'purchase:manage', // ordering, and taking deliveries into stock
    'supplier:pay',
    'store:view', // the general store: what there is, what it cost, every change
    'store:manage', // its items, taking deliveries in, giving out, counting
    'store:ask', // asking it for something, and saying that it came
    'cleaning:ask', // what has to be cleaned, and asking for it
    'cleaning:work', // saying that it is being cleaned, or done
    'meal:setup', // the names, times and prices of meals
    'lab:tests', // the list of tests
    'lab:view',
    'lab:order',
    'imaging:studies', // the list of X-rays and scans
    'imaging:view',
    'imaging:order',
    'theatre:setup', // the operating rooms
    'report:view',
    'figures:view', // the hospital's monthly figures: how many, by age and sex, and nobody's name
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
    'blood:view', // how many units there are, and nothing about who gave or gets them
    'blood:setup', // which tests a unit needs, how long blood keeps, prices
    'incident:manage', // reading what the staff reported, and following it up
    'complaint:take', // writing down what patients and families say
    'complaint:answer', // reading all of it, answering and closing
  ],
  // A doctor sees only their own appointments (appointment.service.js), and so
  // only the medical records of patients who come to them. Nobody else reads
  // consultations: not the front desk, and not the hospital's admin.
  // Anyone who is admitted can be opened by every doctor (admissionView.service.js).
  DOCTOR: ['dashboard:view', 'equipment:view', 'record:view', 'referral:view', 'appointment:view', 'appointment:complete', 'vitals:record', 'consultation:write', 'medicine:view', 'lab:order', 'imaging:order', 'admission:view', 'surgery:view', 'surgery:plan', 'surgery:work', 'emergency:view', 'emergency:arrive', 'ambulance:view', 'blood:view', 'blood:ask', 'blood:give', 'package:view', 'store:ask', 'cleaning:ask', 'figures:view'],
  NURSE: ['dashboard:view', 'equipment:view', 'record:view', 'appointment:view', 'vitals:record', 'admission:view', 'admission:charge', 'surgery:view', 'surgery:work', 'emergency:view', 'emergency:arrive', 'ambulance:view', 'blood:view', 'blood:give', 'store:ask', 'cleaning:ask', 'cleaning:work', 'meal:serve'], // and allergies and diets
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
    'package:view',
    'package:sell',
    'lab:view', // orders to be paid; test names only for those the desk made (labOrder.service.js)
    'lab:order',
    'imaging:view', // the same for X-rays and scans
    'imaging:order',
    'deposit:view',
    'admission:view',
    'admission:manage',
    'admission:charge',
    'admission:account',
    'emergency:view',
    'emergency:arrive',
    'ambulance:view',
    'ambulance:trips',
    'complaint:take',
    'store:ask',
    'cleaning:ask',
  ],
  // Pharmacists see prescriptions, allergies and weight, not the doctor's notes
  // (pharmacy.service.js).
  PHARMACIST: ['dashboard:view', 'equipment:view', 'medicine:view', 'medicine:manage', 'pharmacy:dispense', 'safety:review', 'purchase:view', 'purchase:manage', 'bill:view', 'admission:view', 'store:view', 'store:manage', 'store:ask', 'cleaning:ask'],
  LAB_TECHNICIAN: ['dashboard:view', 'equipment:view', 'lab:tests', 'lab:view', 'lab:work', 'package:view', 'blood:view', 'blood:setup', 'blood:work', 'store:ask', 'cleaning:ask'],
  RADIOGRAPHER: ['dashboard:view', 'equipment:view', 'imaging:studies', 'imaging:view', 'imaging:work', 'package:view', 'store:ask', 'cleaning:ask'], // takes the pictures, writes the reports
  ACCOUNTANT: ['dashboard:view', 'report:view', 'accounts:manage', 'payroll:manage', 'purchase:view', 'supplier:pay', 'bill:view', 'bill:refund', 'deposit:view', 'admission:view', 'admission:account', 'store:view'],
  // Cleaners, the kitchen, porters. The list of meals has a name, a bed, a diet and what
  // the patient can't have; the admin and the front desk don't get it (a diet can tell the illness).
  STAFF: ['dashboard:view', 'equipment:view', 'store:ask', 'cleaning:ask', 'cleaning:work', 'meal:serve'],
};

/** The roles that have a permission, to tell them about something they can act on. */
export const rolesWith = (code) => Object.keys(ROLE_PERMISSIONS).filter((role) => ROLE_PERMISSIONS[role].includes(code));

/** The role's permission codes; none for a role not listed above. */
export const permissionsOf = (role) => ROLE_PERMISSIONS[role] ?? [];
