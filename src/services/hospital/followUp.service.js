import prisma from '../../lib/prisma.js';
import { betweenDays, localDay } from '../../utils/localTime.js';
import { moveDay } from '../../utils/payMath.js';

/**
 * Follow-up visits: a patient who comes back to the same doctor within some days pays
 * less, or nothing. How many days, and what it costs then, is set for each doctor.
 *
 * The days count from the last visit that wasn't a follow-up itself, so cheap visits
 * don't follow each other for ever. While a visit is neither paid nor checked in, what
 * it follows is worked out afresh whenever somebody looks. From then on the appointment
 * remembers it (`followsId`), and a new setting or a refund doesn't change the past.
 */

/** A visit others can follow: the doctor saw the patient, and it was no follow-up. An emergency has its own fee and doesn't count. */
const followable = { status: 'COMPLETED', followsId: null, emergencyVisit: null };

/** Whether coming back to this doctor costs less at all. */
const isCheaper = ({ followUpDays, followUpFee, consultationFee }) => followUpDays !== null && Number(followUpFee) < Number(consultationFee);

/**
 * The earlier visit each of these follows, or null. `visits` are `{ patientId, doctorId,
 * doctor, startsAt }`, with `doctor` the settings. One query for all of them, and none
 * where no doctor has follow-ups.
 */
export async function findFollowed(hospitalId, visits) {
  const asked = visits.flatMap((visit, index) => {
    if (!visit || !isCheaper(visit.doctor)) return [];
    const day = localDay(visit.startsAt);
    return [{ ...visit, index, from: moveDay(day, -visit.doctor.followUpDays), to: day }];
  });
  const followed = visits.map(() => null);
  if (!asked.length) return followed;

  const firstDay = asked.map((visit) => visit.from).sort()[0];
  const lastDay = asked.map((visit) => visit.to).sort().at(-1);
  const earlier = await prisma.appointment.findMany({
    where: {
      hospitalId,
      ...followable,
      patientId: { in: asked.map((visit) => visit.patientId) },
      doctorId: { in: asked.map((visit) => visit.doctorId) },
      startsAt: betweenDays(firstDay, lastDay),
    },
    select: { id: true, startsAt: true, patientId: true, doctorId: true },
    orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
  });
  for (const { index, patientId, doctorId, from, to } of asked) {
    const last = earlier.find((visit) => {
      const day = localDay(visit.startsAt);
      return visit.patientId === patientId && visit.doctorId === doctorId && day >= from && day <= to;
    });
    if (last) followed[index] = { id: last.id, startsAt: last.startsAt };
  }
  return followed;
}

/** What a visit to this doctor costs that follows `earlier`, or no other. `fullFee` is what the desk may ask instead. */
export const feeAfter = ({ consultationFee, followUpFee }, earlier) => ({
  consultationFee: Number(earlier ? followUpFee : consultationFee),
  followUp: earlier ? { ...earlier, fullFee: Number(consultationFee) } : null,
});

/** The same for one visit that isn't written yet. */
export async function priceVisit(hospitalId, { patientId, doctor, startsAt }) {
  const [earlier] = await findFollowed(hospitalId, [{ patientId, doctorId: doctor.id, doctor, startsAt }]);
  return feeAfter(doctor, earlier);
}

/** For the booking page: with which doctors a visit of this patient would be a follow-up now, the last day it would be one, and the fee. */
export async function listFollowUps(hospitalId, patientId) {
  const doctors = await prisma.user.findMany({
    where: { hospitalId, role: 'DOCTOR', isActive: true, doctorProfile: { followUpDays: { not: null } } },
    select: { id: true, doctorProfile: { select: { followUpDays: true, followUpFee: true, consultationFee: true } } },
  });
  const cheaper = new Map(doctors.filter(({ doctorProfile }) => isCheaper(doctorProfile)).map((doctor) => [doctor.id, doctor.doctorProfile]));
  if (!cheaper.size) return [];
  const last = await prisma.appointment.findMany({
    where: { hospitalId, patientId, doctorId: { in: [...cheaper.keys()] }, ...followable },
    select: { id: true, startsAt: true, doctorId: true },
    orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
    distinct: ['doctorId'],
  });
  return last
    .map(({ doctorId, ...earlier }) => {
      const doctor = cheaper.get(doctorId);
      const { consultationFee: fee, followUp } = feeAfter(doctor, earlier);
      return { doctorId, until: moveDay(localDay(earlier.startsAt), doctor.followUpDays), fee, ...followUp };
    })
    .filter(({ until }) => until >= localDay());
}
