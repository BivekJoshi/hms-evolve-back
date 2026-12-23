import { LISTS } from './listColumns.js';

/**
 * What the audit log keeps (middleware/audit.js). Every change that went through is
 * written, with the sentence the person was shown. Reading is only written for what
 * is listed here: someone's medical record, or a paper of theirs.
 */

/** The page of a patient reads each of its sections when it is looked at: together they are one opening. */
export const RECORD_OPENED = 'Opened the record';
const SECTIONS = ['timeline', 'readings', 'care-plans', 'notes', 'medicines', 'doses', 'lab-orders', 'imaging-orders', 'stays', 'blood', 'maternity', 'certificates', 'diet', 'tasks'];

export const OPENINGS = {
  ...Object.fromEntries(Object.keys(LISTS).map((key) => [`GET /lists/${key}/file`, 'Took out a list as a file'])),
  'GET /records/:patientId': RECORD_OPENED,
  ...Object.fromEntries(SECTIONS.map((section) => [`GET /records/:patientId/${section}`, RECORD_OPENED])),
  'GET /records/:patientId/wounds/:woundId/checks/:checkId/photo': RECORD_OPENED,
  'GET /records/:patientId/blood/requests/:bloodRequestId/units': RECORD_OPENED,
  'GET /records/:patientId/papers/:paperId': 'Opened a paper',
  'GET /certificates/:certificateId': 'Opened a certificate',
  'GET /certificates/check/:certificateCode': 'Checked a certificate by its code',
  'GET /appointments/:appointmentId/visit': 'Opened a visit',
  'GET /admissions/:admissionId': 'Opened a stay',
  'GET /admissions/:admissionId/chart': 'Opened the ward chart',
  'GET /emergency/:emergencyId': 'Opened an emergency visit',
  'GET /lab/orders/:orderId': 'Opened lab results',
  'GET /imaging/orders/:imagingOrderId': 'Opened a radiology report',
  'GET /packages/sales/:packageSaleId': 'Opened the results of a check-up package',
  'GET /theatre/surgeries/:surgeryId': 'Opened an operation',
  'GET /theatre/implants': 'Looked through the implants',
  'GET /pharmacy/prescriptions/:consultationId': 'Opened a prescription',
  'GET /pharmacy/stock/:batchId/patients': 'Opened who got a batch',
  'GET /blood/requests/:bloodRequestId': 'Opened a request for blood',
  'GET /blood/units/:bloodUnitId': 'Opened a unit of blood',
  'GET /blood/donors/:donorId': 'Opened a blood donor',
  'GET /incidents/:incidentId': 'Opened an incident',
  'GET /complaints/:complaintId': 'Opened a complaint',
  'GET /hr/people/:staffId/papers/:staffPaperId': 'Opened a staff paper',
  'GET /figures/file': 'Downloaded the monthly figures', // the controller adds which month
  'GET /figures/paper': 'Printed the monthly figures',
  'GET /hr/shares/file': 'Downloaded the shares of the fees', // with the names of patients
  'GET /accounts/bills/file': 'Downloaded the bills', // every patient's name with what they paid
};

/** Where what the person was told reads oddly to someone else. */
export const OTHER_WORDS = {
  'POST /tasks/:taskId/take': 'Took a task',
  'POST /ward-board/handovers': 'Handed over a ward',
  'POST /ward-board/handovers/:handoverId/take': 'Took over a ward',
};

/**
 * Whom nobody but those who work with it may know: the entry names neither the person nor
 * a patient, and says the same for every change. The number is enough to look it up there.
 */
const NAMELESS = /^\/blood\/donors(\/|$)/;
export const isNameless = (path) => NAMELESS.test(path);
export const namelessWords = (method, path) => (method !== 'GET' && isNameless(path) ? 'Changed a blood donor' : null);

/**
 * Written as one neutral sentence, with the patient's record as the address: the admin
 * reads the log, and may not learn who is pregnant or has lost a child. The notes, problems,
 * care plans and what the ward does with blood say the same, or the sentence alone would give it away.
 */
export const RECORD_WRITTEN = 'Wrote in the record';
export const tellsTooMuch = (path) => /^\/records\/:patientId\/(maternity|babies|notes|problems|care-plans|blood)(\/|$)/.test(path);

/** Changes nobody needs to look up or that are kept elsewhere, and people's own notes and reports. */
export const NOT_WRITTEN = [
  'POST /incidents/unnamed', // the entry would name the person who asked not to be named
  'POST /notifications/read',
  ...Object.keys(LISTS).map((key) => `POST /lists/${key}/check`),
  'POST /appointments/:appointmentId/check-medicines',
  'POST /admissions/:admissionId/check-medicines',
  'POST /hr/me/break',
  'PUT /hr/me/report',
  'POST /hr/me/notes',
  'PUT /hr/me/notes/:noteId',
  'DELETE /hr/me/notes/:noteId',
];

/** Pages reload and drafts save by themselves: the same person doing the same again soon is one entry. */
export const ONE_ENTRY_MINUTES = 30;
export const REPEATING = [...Object.values(OPENINGS), 'Draft saved'];

/**
 * Where what was typed is kept as well: settings, prices, staff and the patient's
 * own details. Never for anything medical, and not for ambulance trips: a note may be.
 */
const KEPT = [
  /^\/hr(?!\/me\/clock$)(\/|$)/, // leaving may bring a report on the day, for the admins to read
  // Testimonials and messages may tell of an illness, and go for good; pages keep their own versions
  /^\/website(?!\/(testimonials|messages|pages|posts))(\/|$)/,
  /^\/(staff|doctors|departments|services|tax-rules|insurers|wards|beds|accounts|purchasing|licences|equipment|letterhead|limits|ambulances(?!\/trips)|emergency\/setup)(\/|$)/,
  /^\/(lab\/(tests|controls|outside-labs)|imaging\/studies|theatre\/rooms|pharmacy\/(medicines|stock|write-offs|controlled|safety))(\/|$)/,
  /^\/blood\/setup(\/|$)/,
  /^\/store\/(items|batches|counts)(\/|$)/,
  /^\/meals\/times(\/|$)/,
  /^\/packages(\/:packageId)?$/,
  /^\/patients(\/:patientId)?$/,
];
export const keepsDetails = (path) => KEPT.some((pattern) => pattern.test(path));
