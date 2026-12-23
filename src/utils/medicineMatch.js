import { GROUPS, OTHER_NAMES } from '../config/medicineSafety.js';

/**
 * Whether two names mean the same medicine or group. Doctors, nurses and the
 * medicine list all spell in their own way, so this compares loosely: a warning too
 * many costs a moment, a missed allergy can cost a life.
 */

const NOT_A_NAME = /^(\d.*|mg|g|gm|mcg|µg|ml|l|iu|units?|meq|mmol|tabs?|tablets?|caps?|capsules?|syrup|syp|susp|suspension|inj|injection|infusion|drops?|cream|ointment|gel|inhaler|patch|solution|allergy|allergic|to|and|or|the|all|any|drugs?|medicines?|group)$/;
const LONG = 6; // letters that are enough to be found inside a longer word: "penicillin" in "benzylpenicillin"
const SHORT = 3;
const OTHER_NAME = new RegExp(Object.keys(OTHER_NAMES).join('|'), 'g');

/** "Amoxicillin 500 mg capsule" → "amoxicillin". Sulfates get a name of their own: they are not sulfa medicines. */
export const plainName = (text) =>
  (text ?? '')
    .toLowerCase()
    .replaceAll('sulph', 'sulf')
    .replaceAll('sulfate', 'so4')
    .replaceAll('ceph', 'cef')
    .replace(OTHER_NAME, (name) => OTHER_NAMES[name])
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

/** Worked out once: a page over the whole medicine list asks for them a hundred thousand times. */
const PLAIN = new Map(GROUPS.map((group) => [group, { name: plainName(group.name), members: group.members.map(plainName) }]));

/** The group someone calls by its name: "NSAIDs", "Penicillin". Whole words only: nystatin is not a statin. */
const groupNamed = (name) => GROUPS.find((group) => ` ${name} `.includes(` ${PLAIN.get(group).name} `));
const groupsWith = (name) => GROUPS.filter((group) => PLAIN.get(group).members.some((member) => isIn(member, name)));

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
  if (group && plain === PLAIN.get(group).name) return false;
  return [medicine, ...medicine.parts].some((part) => sameName(plain, part.plain));
}

/** Nearly how it sounds: "penicilline" and "penicilin" come out the same. */
const sound = (word) => word.replaceAll('ph', 'f').replaceAll('y', 'i').replace(/(.)\1+/g, '$1').replace(/e$/, '');

/** Whether two long words are the same but for one letter: another one, one missing, or two that changed places. */
function isNearly(a, b) {
  const [short, long] = a.length > b.length ? [b, a] : [a, b];
  if (short.length < LONG || long.length > short.length + 1) return false;
  let same = 0;
  while (same < short.length && short[same] === long[same]) same += 1;
  const rest = long.slice(same + 1);
  if (short.slice(same) === rest || short.slice(same + 1) === rest) return true;
  return short.length === long.length && short[same] === long[same + 1] && short[same + 1] === long[same] && short.slice(same + 2) === long.slice(same + 2);
}

/** The long words of plain names, each with its sound. */
const wordsOf = (names) => new Map(names.flatMap((name) => name.split(' ')).filter((word) => word.length >= LONG).map((word) => [word, sound(word)]));
const KNOWN = wordsOf(GROUPS.flatMap(({ name, members }) => [name, ...members]).map(plainName));

/** A plain name with its slips put right by the words that are `known`. */
const respell = (plain, known) =>
  plain
    .split(' ')
    .map((word) => {
      if (known.has(word)) return word;
      const heard = sound(word);
      return [...known.keys()].find((right) => isNearly(heard, known.get(right))) ?? word;
    })
    .join(' ');

/**
 * As `isCalled`, and also when they share a group of which one reaction means all: allergic to
 * ampicillin, so not amoxicillin either. Only here a slip counts as the right word, on either side:
 * an allergy to "Penicilin" would say nothing otherwise, and nobody would notice.
 */
export function isAllergicTo(medicine, substance) {
  const names = [medicine, ...medicine.parts].map((part) => part.plain);
  const groups = [...medicine.groups, ...names.flatMap((name) => groupsWith(respell(name, KNOWN)))];
  const known = new Map([...KNOWN, ...wordsOf(names)]);
  return [substance, respell(plainName(substance), known)].some(
    (name) => isCalled({ ...medicine, groups }, name) || groupsWith(plainName(name)).some((group) => group.sharesAllergy && groups.includes(group)),
  );
}

/** What makes two medicines one too many, in words, or null. */
export function inCommon(a, b) {
  if (sameName(a.plain, b.plain)) return 'the same medicine';
  const group = a.groups.find((item) => item.isDouble && b.groups.includes(item));
  if (group) return `both ${group.name}`;
  const part = [a, ...a.parts].find((item) => [b, ...b.parts].some((other) => item.plain && item.plain === other.plain));
  return part ? `both contain ${part.name}` : null;
}
