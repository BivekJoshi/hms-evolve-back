import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { isStillTaken } from '../../utils/doseTimes.js';
import { inCommon, isAllergicTo, isCalled, isSameMedicine } from '../../utils/medicineMatch.js';
import { readText } from '../../utils/readBody.js';
import { activePairs, contentsOf, lookUp } from './medicineSafety.service.js';

/**
 * Looking at a prescription before it counts: allergies, pairs the hospital warns
 * about, and the same medicine twice, also against what the patient already takes.
 * It knows names and the hospital's own lists, not doses, age, kidneys or pregnancy.
 *
 * Each warning is `{ kind, level, text, positions }`. `level` is STOP (can't be
 * prescribed), REASON (the doctor writes why) or NOTE (only shown).
 */

const LOOK_BACK_MS = 365 * 24 * 60 * 60 * 1000;

/** `{ name, medicineId }` of what earlier prescriptions here left running, and on a round also what is ordered on the ward. */
async function readCurrent(hospitalId, patientId, admissionId) {
  const earlier = await prisma.consultation.findMany({
    where: {
      hospitalId,
      patientId,
      OR: [
        { kind: { in: ['VISIT', 'DISCHARGE'] }, finishedAt: { gte: new Date(Date.now() - LOOK_BACK_MS) } },
        ...(admissionId ? [{ admissionId, kind: 'ROUND', finishedAt: { not: null } }] : []),
      ],
    },
    select: { finishedAt: true, medicines: { where: { stop: null }, select: { medicineId: true, name: true, frequency: true, duration: true } } },
    orderBy: { id: 'desc' },
  });
  return earlier.flatMap(({ finishedAt, medicines }) => medicines.filter((medicine) => isStillTaken({ ...medicine, orderedAt: finishedAt })));
}

/**
 * The warnings about `medicines` (`{ medicineId?, name }`) for a patient, or for
 * nobody known. `beside` are others given at the same time that a doctor has already
 * looked at: only what is new with them counts. `admissionId` when it is a round.
 */
export async function checkMedicines(hospitalId, patientId, medicines, { beside = [], admissionId = null } = {}) {
  if (!medicines.length) return [];
  const [allergies, pairs, current] = await Promise.all([
    patientId ? prisma.allergy.findMany({ where: { hospitalId, patientId, removedAt: null }, select: { substance: true, reaction: true, isSevere: true }, orderBy: { id: 'asc' } }) : [],
    activePairs(hospitalId),
    patientId ? readCurrent(hospitalId, patientId, admissionId) : [],
  ]);
  const others = [...beside, ...current.filter(({ name }) => !beside.some((item) => isSameMedicine(item.name, name)))];
  const described = await lookUp(hospitalId, [...medicines, ...others]);
  const fresh = described.slice(0, medicines.length);
  const known = described.slice(medicines.length);
  const contents = await contentsOf(hospitalId, allergies.map(({ substance }) => substance));

  const warnings = new Map();
  const warn = (kind, level, text, positions) => {
    if (!warnings.has(text)) warnings.set(text, { kind, level, text, positions });
  };

  fresh.forEach((medicine, index) => {
    allergies.forEach(({ substance, reaction, isSevere }, i) => {
      const cause = [substance, ...contents[i]].find((name) => isAllergicTo(medicine, name));
      if (!cause) return;
      const what = cause === substance ? substance : `${substance}, which contains ${cause}`;
      warn('ALLERGY', isSevere ? 'STOP' : 'REASON', `${medicine.name}: the patient is allergic to ${what}${reaction ? ` (${reaction})` : ''}`, [index + 1]);
    });
  });
  fresh.forEach((medicine, index) => {
    const rest = [
      ...fresh.slice(index + 1).map((other, i) => ({ other, words: other.name, positions: [index + 1, index + 2 + i] })),
      ...known.map((other, i) => ({ other, words: i < beside.length ? other.name : `${other.name}, which the patient already takes`, positions: [index + 1] })),
    ];
    for (const { other, words, positions } of rest) {
      const pair = pairs.find(({ first, second }) => (isCalled(medicine, first) && isCalled(other, second)) || (isCalled(medicine, second) && isCalled(other, first)));
      if (pair) warn('PAIR', 'REASON', `${medicine.name} with ${words}: ${pair.effect}`, positions);
      const shared = inCommon(medicine, other);
      if (shared) warn('SAME', 'NOTE', `${medicine.name} and ${words}: ${shared}`, positions);
    }
  });
  const order = { STOP: 0, REASON: 1, NOTE: 2 };
  return [...warnings.values()].sort((a, b) => order[a.level] - order[b.level]);
}

/**
 * Allergies that speak against medicines already ordered, and that no doctor has answered:
 * often nobody asks before the patient is on the ward. `lines` are prescribed medicines
 * with the `warnings` their consultation keeps.
 */
export async function unansweredAllergies(hospitalId, patientId, lines) {
  const warnings = await checkMedicines(hospitalId, patientId, lines);
  return warnings.filter(({ kind, text, positions: [position] }) => kind === 'ALLERGY' && !lines[position - 1].consultation.warnings.includes(text));
}

/** Refuse what can't be given to someone who nearly died of it. `wayOut` says what to do. */
export function refuseSevere(warnings, wayOut) {
  const stop = warnings.find((warning) => warning.level === 'STOP');
  if (stop) throw ApiError.conflict(`${stop.text}. That was life-threatening. ${wayOut}`, { code: 'SEVERE_ALLERGY', warnings });
}

/** What a prescription keeps of its warnings, once the doctor has written `warningReason`. */
export function answerWarnings(warnings, body) {
  refuseSevere(warnings, 'Choose another medicine, or correct the allergy if it is wrong.');
  const serious = warnings.filter((warning) => warning.level === 'REASON').map((warning) => warning.text);
  const reason = readText(body, 'warningReason', 'The reason', { maxLength: 500 });
  if (serious.length && !reason) {
    throw ApiError.conflict(`${serious.join('. ')}. Write why it is right all the same, or change the prescription.`, { code: 'REASON_NEEDED', warnings });
  }
  return { warnings: serious, warningReason: serious.length ? reason : null };
}
