/**
 * Which blood fits whom. The standard rules of ABO and Rh, in one place and without
 * looking anything up, so that every combination can be tested (test/bloodMatch.test.js).
 */

export const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
export const COMPONENT_NAMES = { WHOLE_BLOOD: 'whole blood', RED_CELLS: 'red cells', PLASMA: 'plasma', PLATELETS: 'platelets', CRYO: 'cryo' };

const isPositive = (group) => group.endsWith('+');
/** The antigens on the red cells: "AB+" has A and B, "O-" none. */
const antigens = (group) => [...group.slice(0, -1)].filter((letter) => letter !== 'O');
const within = (few, many) => few.every((antigen) => many.includes(antigen));

/** Red cells must not bring an antigen the patient lacks. */
const redCellsFit = (patient, unit) => within(antigens(unit), antigens(patient));
/** Plasma brings antibodies against what its donor lacks: the donor must have all the patient has. */
const plasmaFits = (patient, unit) => within(antigens(patient), antigens(unit));

const FITS = {
  RED_CELLS: redCellsFit,
  WHOLE_BLOOD: (patient, unit) => redCellsFit(patient, unit) && plasmaFits(patient, unit), // so the same ABO group
  PLASMA: plasmaFits,
  PLATELETS: plasmaFits,
  CRYO: plasmaFits,
};
const HAS_RED_CELLS = ['RED_CELLS', 'WHOLE_BLOOD'];
const ONLY_WARN = ['PLATELETS', 'CRYO'];

/**
 * How a unit fits a patient. `patientGroup` is null while it isn't confirmed.
 *
 *   OK      it may be given
 *   ASK_RH  only if a doctor decides so: Rh-positive red cells for someone Rh-negative or unknown
 *   WARN    not the best choice, and somebody has to say yes to it
 *   NO      never
 *
 * @returns {{ fit: 'OK' | 'ASK_RH' | 'WARN' | 'NO', reason: string | null }}
 */
export function howItFits(component, patientGroup, unitGroup) {
  if (!Object.hasOwn(FITS, component) || !BLOOD_GROUPS.includes(unitGroup) || (patientGroup !== null && !BLOOD_GROUPS.includes(patientGroup))) {
    return { fit: 'NO', reason: 'The component or a blood group is not known.' };
  }
  const name = COMPONENT_NAMES[component];
  if (patientGroup === null) {
    // Whatever the patient's group turns out to be, it has to fit: red cells without antigens, plasma without antibodies.
    if (component === 'RED_CELLS' && !unitGroup.startsWith('O')) return { fit: 'NO', reason: "The patient's group is not confirmed: only red cells of group O can be given." };
    if (component === 'WHOLE_BLOOD') return { fit: 'NO', reason: "The patient's group is not confirmed: whole blood can't be given." };
    if (component === 'PLASMA' && !unitGroup.startsWith('AB')) return { fit: 'NO', reason: "The patient's group is not confirmed: only plasma of group AB can be given." };
    if (ONLY_WARN.includes(component) && !unitGroup.startsWith('AB')) return { fit: 'WARN', reason: `The patient's group is not confirmed, and this unit of ${name} is ${unitGroup}.` };
  } else if (!FITS[component](patientGroup, unitGroup)) {
    const reason = `The patient is ${patientGroup} and this unit of ${name} is ${unitGroup}.`;
    return ONLY_WARN.includes(component) ? { fit: 'WARN', reason } : { fit: 'NO', reason: `${reason} They don't go together.` };
  }
  const isRhRisk = isPositive(unitGroup) && (patientGroup === null || !isPositive(patientGroup));
  if (isRhRisk && HAS_RED_CELLS.includes(component)) {
    return { fit: 'ASK_RH', reason: `This unit is Rh-positive and the patient ${patientGroup ? `is ${patientGroup}` : 'may be Rh-negative'}. A doctor has to decide that it may be given.` };
  }
  if (isRhRisk && component === 'PLATELETS') return { fit: 'WARN', reason: `This unit of platelets is Rh-positive and the patient ${patientGroup ? `is ${patientGroup}` : 'may be Rh-negative'}.` };
  return { fit: 'OK', reason: null };
}
