import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BLOOD_GROUPS, howItFits } from '../src/utils/bloodMatch.js';

/**
 * Every patient against every unit, written out by hand and not worked out, so that a slip
 * in the rules can't hide in the test as well.
 *   o it fits   R only if a doctor decides (Rh)   w somebody is warned   . never
 */
const LETTERS = { OK: 'o', ASK_RH: 'R', WARN: 'w', NO: '.' };
const UNITS = ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'];

const TABLES = {
  RED_CELLS: {
    //    O- O+ A- A+ B- B+ AB- AB+
    'O-': 'o  R  .  .  .  .  .  .',
    'O+': 'o  o  .  .  .  .  .  .',
    'A-': 'o  R  o  R  .  .  .  .',
    'A+': 'o  o  o  o  .  .  .  .',
    'B-': 'o  R  .  .  o  R  .  .',
    'B+': 'o  o  .  .  o  o  .  .',
    'AB-': 'o  R  o  R  o  R  o  R',
    'AB+': 'o  o  o  o  o  o  o  o',
    null: 'o  R  .  .  .  .  .  .',
  },
  WHOLE_BLOOD: {
    'O-': 'o  R  .  .  .  .  .  .',
    'O+': 'o  o  .  .  .  .  .  .',
    'A-': '.  .  o  R  .  .  .  .',
    'A+': '.  .  o  o  .  .  .  .',
    'B-': '.  .  .  .  o  R  .  .',
    'B+': '.  .  .  .  o  o  .  .',
    'AB-': '.  .  .  .  .  .  o  R',
    'AB+': '.  .  .  .  .  .  o  o',
    null: '.  .  .  .  .  .  .  .',
  },
  PLASMA: {
    'O-': 'o  o  o  o  o  o  o  o',
    'O+': 'o  o  o  o  o  o  o  o',
    'A-': '.  .  o  o  .  .  o  o',
    'A+': '.  .  o  o  .  .  o  o',
    'B-': '.  .  .  .  o  o  o  o',
    'B+': '.  .  .  .  o  o  o  o',
    'AB-': '.  .  .  .  .  .  o  o',
    'AB+': '.  .  .  .  .  .  o  o',
    null: '.  .  .  .  .  .  o  o',
  },
  PLATELETS: {
    'O-': 'o  w  o  w  o  w  o  w',
    'O+': 'o  o  o  o  o  o  o  o',
    'A-': 'w  w  o  w  w  w  o  w',
    'A+': 'w  w  o  o  w  w  o  o',
    'B-': 'w  w  w  w  o  w  o  w',
    'B+': 'w  w  w  w  o  o  o  o',
    'AB-': 'w  w  w  w  w  w  o  w',
    'AB+': 'w  w  w  w  w  w  o  o',
    null: 'w  w  w  w  w  w  o  w',
  },
  CRYO: {
    'O-': 'o  o  o  o  o  o  o  o',
    'O+': 'o  o  o  o  o  o  o  o',
    'A-': 'w  w  o  o  w  w  o  o',
    'A+': 'w  w  o  o  w  w  o  o',
    'B-': 'w  w  w  w  o  o  o  o',
    'B+': 'w  w  w  w  o  o  o  o',
    'AB-': 'w  w  w  w  w  w  o  o',
    'AB+': 'w  w  w  w  w  w  o  o',
    null: 'w  w  w  w  w  w  o  o',
  },
};

for (const [component, table] of Object.entries(TABLES)) {
  test(`${component}: every patient against every unit`, () => {
    assert.deepEqual(Object.keys(table).sort(), [...BLOOD_GROUPS, 'null'].sort());
    for (const [patient, row] of Object.entries(table)) {
      const found = UNITS.map((unit) => LETTERS[howItFits(component, patient === 'null' ? null : patient, unit).fit]);
      assert.deepEqual(found, row.split(/\s+/), `patient ${patient}: ${UNITS.join(' ')}`);
    }
  });
}

test('what is not known never fits, and everything but a plain yes gives its reason', () => {
  assert.equal(howItFits('RED_CELLS', 'O', 'O-').fit, 'NO');
  assert.equal(howItFits('RED_CELLS', undefined, 'O-').fit, 'NO');
  assert.equal(howItFits('RED_CELLS', 'A+', undefined).fit, 'NO');
  assert.equal(howItFits('RED_CELLS', 'A+', '').fit, 'NO');
  assert.equal(howItFits('MILK', 'A+', 'A+').fit, 'NO');
  assert.equal(howItFits('toString', 'A+', 'A+').fit, 'NO');
  for (const component of Object.keys(TABLES)) {
    for (const patient of [...BLOOD_GROUPS, null]) {
      for (const unit of BLOOD_GROUPS) {
        const { fit, reason } = howItFits(component, patient, unit);
        assert.equal(fit === 'OK', reason === null, `${component} ${patient} ${unit}`);
      }
    }
  }
});
