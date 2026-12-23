/**
 * The age groups of the monthly figures. The health ministry's monthly form counts in other
 * groups in its older edition than in the newer one. These are cut wherever either of them
 * cuts, so that the groups of both can be added up from them: for outpatients 0-9 and 10-19
 * from the first three, for instance, and 20-59, or 60 and over from the last two. Whoever
 * moves a border has to check that against both editions.
 *
 * Each group goes up to where the next one begins. `from` is an age as PostgreSQL writes it.
 */

/** Outpatients and the emergency department. */
export const VISIT_AGES = [
  { label: '0–9', from: '0 days' },
  { label: '10–14', from: '10 years' },
  { label: '15–19', from: '15 years' },
  { label: '20–59', from: '20 years' },
  { label: '60–69', from: '60 years' },
  { label: '70 and over', from: '70 years' },
];

/** Inpatients and diagnoses. */
export const STAY_AGES = [
  { label: 'Up to 28 days', from: '0 days' },
  { label: '29 days to under 1 year', from: '29 days' },
  { label: '1–4', from: '1 year' },
  { label: '5–14', from: '5 years' },
  { label: '15–19', from: '15 years' },
  { label: '20–29', from: '20 years' },
  { label: '30–39', from: '30 years' },
  { label: '40–49', from: '40 years' },
  { label: '50–59', from: '50 years' },
  { label: '60–69', from: '60 years' },
  { label: '70 and over', from: '70 years' },
];

/** Women who gave birth. */
export const MOTHER_AGES = [
  { label: 'Under 20', from: '0 days' },
  { label: '20–34', from: '20 years' },
  { label: '35 and over', from: '35 years' },
];

/** No birthday on record, or one that can't be right. In every table, so that the sums agree. */
export const AGE_UNKNOWN = 'Age unknown';
