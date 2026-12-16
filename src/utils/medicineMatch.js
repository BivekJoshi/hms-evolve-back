import { GROUPS } from '../config/medicineSafety.js';

/**
 * Whether two names mean the same medicine or group. Doctors, nurses and the
 * medicine list all spell in their own way, so this compares loosely: a warning too
 * many costs a moment, a missed allergy can cost a life.
 */

const NOT_A_NAME = /^(\d.*|mg|g|gm|mcg|µg|ml|l|iu|units?|meq|mmol|tabs?|tablets?|caps?|capsules?|syrup|syp|susp|suspension|inj|injection|infusion|drops?|cream|ointment|gel|inhaler|patch|solution|allergy|allergic|to|and|or|the|all|any|drugs?|medicines?|group)$/;
const LONG = 6; // letters that are enough to be found inside a longer word: "penicillin" in "benzylpenicillin"
const SHORT = 3;

/** "Amoxicillin 500 mg capsule" → "amoxicillin". Sulfates get a name of their own: they are not sulfa medicines. */
export const plainName = (text) =>
  (text ?? '')
    .toLowerCase()
    .replaceAll('sulph', 'sulf')
    .replaceAll('sulfate', 'so4')
    .replace(/[^\p{L}\p{M}\d.]+/gu, ' ')
    .split(' ')
    .filter((word) => word && !NOT_A_NAME.test(word))
    .map((word) => (word.length > 5 ? word.replace(/s$/, '') : word))
    .join(' ');

const joined = (name) => name.replaceAll(' ', '');

/** Whether `part` is found in `whole`, both plain names. */
function isIn(part, whole) {
  if (part.length < SHORT) return part !== '' && part === whole;
  if (joined(part).length >= LONG) return joined(whole).includes(joined(part));
  return ` ${whole}`.includes(` ${part}`);
}

const sameName = (a, b) => Boolean(a && b) && (isIn(a, b) || isIn(b, a));

/** Whether two names, as written, mean the same medicine. */
export const isSameMedicine = (a, b) => sameName(plainName(a), plainName(b));

/** The group someone calls by its name: "NSAIDs", "Penicillin". Whole words only: nystatin is not a statin. */
const groupNamed = (name) => GROUPS.find((group) => ` ${name} `.includes(` ${plainName(group.name)} `));
const groupsWith = (name) => GROUPS.filter((group) => group.members.some((member) => isIn(plainName(member), name)));

/**
 * What a medicine is, for comparing: `{ name, plain, parts, groups }`. `contains` is
 * the medicine list's own text, "Amoxicillin, Penicillin".
 */
export function describeMedicine({ name, contains }) {
  const plain = plainName(name);
  const written = (contains ?? '').split(',').map((text) => ({ name: text.trim(), plain: plainName(text) })).filter((part) => part.plain);
  const groups = new Set([...groupsWith(plain), ...written.flatMap((part) => [groupNamed(part.plain), ...groupsWith(part.plain)])]);
  groups.delete(undefined);
  return { name, plain, parts: written.filter((part) => !groupNamed(part.plain)), groups: [...groups] };
}

/** Whether a medicine is, contains or belongs to what `term` names: "Penicillin", "NSAID", "Warfarin". */
export function isCalled(medicine, term) {
  const plain = plainName(term);
  const group = groupNamed(plain);
  if (group && medicine.groups.includes(group)) return true;
  if (group && plain === plainName(group.name)) return false;
  return [medicine, ...medicine.parts].some((part) => sameName(plain, part.plain));
}

/** As `isCalled`, and also when they share a group of which one reaction means all: allergic to ampicillin, so not amoxicillin either. */
export function isAllergicTo(medicine, substance) {
  return isCalled(medicine, substance) || groupsWith(plainName(substance)).some((group) => group.sharesAllergy && medicine.groups.includes(group));
}

/** What makes two medicines one too many, in words, or null. */
export function inCommon(a, b) {
  if (sameName(a.plain, b.plain)) return 'the same medicine';
  const group = a.groups.find((item) => item.isDouble && b.groups.includes(item));
  if (group) return `both ${group.name}`;
  const part = [a, ...a.parts].find((item) => [b, ...b.parts].some((other) => item.plain && item.plain === other.plain));
  return part ? `both contain ${part.name}` : null;
}
