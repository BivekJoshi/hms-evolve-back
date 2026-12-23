import { permissionsOf } from '../../config/permissions.js';

const DAY = 24 * 60 * 60 * 1000;

/** Who still lies in the emergency department: also those who are to stay, until there is a bed for them. */
export const isThere = { OR: [{ endedAt: null }, { outcome: 'ADMITTED', admission: { status: 'REQUESTED' } }] };

/** Those who are gone: it ended, and they are not waiting for a bed here. */
export const hasLeft = { endedAt: { not: null }, OR: [{ outcome: { not: 'ADMITTED' } }, { admission: { status: { not: 'REQUESTED' } } }] };

/** The same of one visit, read with `outcome`, `endedAt` and the status of its `admission`. */
export const isStillThere = ({ outcome, endedAt, admission }) => !endedAt || (outcome === 'ADMITTED' && admission?.status === 'REQUESTED');

/** They were to stay, and the bed was cancelled before they had one. */
export const gotNoBed = ({ outcome, admission }) => outcome === 'ADMITTED' && admission?.status === 'CANCELLED' && !admission.admittedAt;

/** Not their record: somebody who left before anyone saw them is no patient of anybody here. */
export const wasPatient = { OR: [{ outcome: null }, { outcome: { not: 'LEFT_UNSEEN' } }] };

/**
 * The emergency visits a person may open. Like a hospital stay: whoever is on duty looks
 * after everyone who is there now, and for a day after they left, so that notes can be
 * finished. Later on only the doctors who had the patient. The front desk and the admin
 * see them all, without the medical part (emergencyView.service.js).
 */
export function emergenciesOf(user) {
  const { hospitalId } = user;
  const allowed = permissionsOf(user.role);
  if (!allowed.includes('emergency:view')) return { hospitalId, id: -1 };
  if (!allowed.includes('vitals:record')) return { hospitalId };
  return {
    hospitalId,
    OR: [
      isThere,
      { endedAt: { gt: new Date(Date.now() - DAY) } },
      ...(allowed.includes('consultation:write') ? [{ doctors: { some: { doctorId: user.id } } }] : []),
    ],
  };
}
