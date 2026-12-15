/**
 * What each role may do. The one place to change it: routes check these codes
 * (middleware/auth.js), and the frontend receives the user's own list with the
 * session, so its menu and pages follow without another request.
 *
 * A new feature adds its codes here and to the roles that should have them.
 */
const ROLE_PERMISSIONS = {
  SUPER_ADMIN: ['verification:review', 'plan:manage'],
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
  ],
  // A doctor sees and completes only their own appointments (appointment.service.js).
  DOCTOR: ['dashboard:view', 'appointment:view', 'appointment:complete'],
  NURSE: ['dashboard:view', 'appointment:view'],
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
  ],
  PHARMACIST: ['dashboard:view'],
  LAB_TECHNICIAN: ['dashboard:view'],
  ACCOUNTANT: ['dashboard:view', 'bill:view', 'bill:refund'],
  STAFF: ['dashboard:view'],
};

/** The role's permission codes; none for a role not listed above. */
export const permissionsOf = (role) => ROLE_PERMISSIONS[role] ?? [];
