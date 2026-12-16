import prisma from '../../lib/prisma.js';
import { latestReadingFirst, patientSelect, readingsThatCount, vitalsSelect } from '../../lib/selects.js';
import { lookUp } from './medicineSafety.service.js';
import { toPatient } from './patient.service.js';
import { nurseSelect, toHomeDay, toNurse } from './stayPlan.service.js';
import { toVitals } from './visit.service.js';
import { dosesDue, nextReading } from './wardChart.service.js';

/** The next dose of every medicine, soonest first: `Map(stay → [{ id, name, dose, isTimeCritical, dueAt, isLate }])`. */
async function findDoses(hospitalId, stays) {
  const ofVisit = new Map(stays.filter((stay) => stay.appointmentId).map((stay) => [stay.appointmentId, stay.id]));
  const medicines = await prisma.prescribedMedicine.findMany({
    where: {
      consultation: { hospitalId, finishedAt: { not: null }, OR: [{ kind: 'ROUND', admissionId: { in: stays.map((stay) => stay.id) } }, { appointmentId: { in: [...ofVisit.keys()] } }] },
    },
    select: {
      id: true, medicineId: true, name: true, dose: true, frequency: true, duration: true,
      consultation: { select: { admissionId: true, appointmentId: true, finishedAt: true } },
      stop: { select: { prescribedId: true } },
      givenOnWard: { where: { cancelledAt: null }, select: { givenAt: true }, orderBy: { givenAt: 'desc' }, take: 1 },
    },
    orderBy: [{ consultationId: 'desc' }, { position: 'asc' }],
  });
  const safety = await lookUp(hospitalId, medicines);
  const marked = medicines.map((medicine, i) => ({ ...medicine, isTimeCritical: safety[i].isTimeCritical }));
  const perStay = Map.groupBy(marked, ({ consultation }) => consultation.admissionId ?? ofVisit.get(consultation.appointmentId));
  return new Map(
    stays.map(({ id, admittedAt }) => {
      const rows = (perStay.get(id) ?? []).map(({ consultation, stop, givenOnWard: [last], ...medicine }) => ({ ...medicine, orderedAt: consultation.finishedAt, isStopped: Boolean(stop), lastAt: last?.givenAt }));
      const due = dosesDue(rows, admittedAt);
      const doses = rows.filter((row) => due.has(row.id)).map(({ id: prescribedId, name, dose, isTimeCritical }) => ({ id: prescribedId, name, dose, isTimeCritical, ...due.get(prescribedId) }));
      return [id, doses.sort((a, b) => a.dueAt - b.dueAt)];
    }),
  );
}

/**
 * Everyone who is in the hospital now, ward by ward and bed by bed, with what the
 * next shift needs to know: their nurse, allergies, the doses that are due or late, the last readings and when more are due,
 * the latest handover note, and the operation they are waiting for.
 */
export async function readWardBoard({ hospitalId }) {
  const stays = await prisma.admission.findMany({
    where: { hospitalId, status: 'ADMITTED' },
    select: {
      id: true,
      admissionNo: true,
      admittedAt: true,
      appointmentId: true,
      readyAt: true,
      readingsEvery: true,
      homeOn: true,
      nurses: nurseSelect,
      doctor: { select: { id: true, name: true } },
      patient: { select: { ...patientSelect, allergiesCheckedAt: true, allergies: { where: { removedAt: null }, select: { substance: true }, orderBy: { id: 'asc' } } } },
      stays: { where: { endedAt: null }, select: { bedName: true, bedId: true, bed: { select: { ward: { select: { id: true, name: true } } } } } },
      vitalSigns: { where: readingsThatCount, select: vitalsSelect, orderBy: latestReadingFirst, take: 1 },
      nursingNotes: { where: { kind: 'HANDOVER' }, select: { text: true, createdAt: true, writtenBy: { select: { name: true } } }, orderBy: { id: 'desc' }, take: 1 },
      surgeries: {
        where: { status: { in: ['PLANNED', 'IN_THEATRE', 'RECOVERY'] } },
        select: { id: true, operation: true, startsAt: true, status: true, room: { select: { name: true } } },
        orderBy: { startsAt: 'asc' },
        take: 1,
      },
      _count: { select: { carePlans: { where: { endedAt: null } } } },
    },
  });

  const doses = await findDoses(hospitalId, stays);
  const now = new Date();
  const rows = stays.map(({ appointmentId: _appointmentId, patient: { allergies, allergiesCheckedAt, ...patient }, stays: [place], vitalSigns: [last], nursingNotes: [handover], surgeries: [surgery], nurses, homeOn, _count, ...stay }) => {
    const nextReadingAt = nextReading(stay, last?.createdAt);
    return {
      ...stay,
      patient: toPatient(patient),
      ward: place.bed.ward,
      bedName: place.bedName,
      allergies: allergies.map((allergy) => allergy.substance),
      allergiesChecked: allergies.length > 0 || Boolean(allergiesCheckedAt),
      vitals: last ? toVitals(last) : null,
      nextReadingAt,
      isReadingDue: Boolean(nextReadingAt) && nextReadingAt <= now,
      nurse: toNurse(nurses),
      homeOn: toHomeDay(homeOn),
      doses: doses.get(stay.id),
      lateDoses: doses.get(stay.id).filter((dose) => dose.isLate),
      handover: handover ? { ...handover, writtenBy: handover.writtenBy.name } : null,
      openPlans: _count.carePlans,
      surgery: surgery ? { ...surgery, room: surgery.room.name } : null,
    };
  });

  const byName = new Intl.Collator('en', { numeric: true }); // bed 2 before bed 10
  rows.sort((a, b) => byName.compare(a.ward.name, b.ward.name) || a.ward.id - b.ward.id || byName.compare(a.bedName, b.bedName));
  const wards = [...new Map(rows.map((row) => [row.ward.id, row.ward])).values()];
  return { wards: wards.map((ward) => ({ ...ward, patients: rows.filter((row) => row.ward.id === ward.id).map(({ ward: _, ...row }) => row) })) };
}
