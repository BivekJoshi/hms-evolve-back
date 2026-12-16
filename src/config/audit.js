/**
 * What the audit log keeps (middleware/audit.js). Every change that went through is
 * written, with the sentence the person was shown. Reading is only written for what
 * is listed here: someone's medical record, or a paper of theirs.
 */

/** The page of a patient reads each of its sections when it is looked at: together they are one opening. */
export const RECORD_OPENED = 'Opened the record';
const SECTIONS = ['timeline', 'readings', 'care-plans', 'notes', 'medicines', 'doses', 'lab-orders', 'imaging-orders', 'stays'];

export const OPENINGS = {
  'GET /records/:patientId': RECORD_OPENED,
  ...Object.fromEntries(SECTIONS.map((section) => [`GET /records/:patientId/${section}`, RECORD_OPENED])),
  'GET /records/:patientId/papers/:paperId': 'Opened a paper',
  'GET /appointments/:appointmentId/visit': 'Opened a visit',
  'GET /admissions/:admissionId': 'Opened a stay',
  'GET /admissions/:admissionId/chart': 'Opened the ward chart',
  'GET /lab/orders/:orderId': 'Opened lab results',
  'GET /imaging/orders/:imagingOrderId': 'Opened a radiology report',
  'GET /theatre/surgeries/:surgeryId': 'Opened an operation',
  'GET /theatre/implants': 'Looked through the implants',
  'GET /pharmacy/prescriptions/:consultationId': 'Opened a prescription',
  'GET /pharmacy/stock/:batchId/patients': 'Opened who got a batch',
  'GET /hr/people/:staffId/papers/:staffPaperId': 'Opened a staff paper',
};

/** Where what the person was told reads oddly to someone else. */
export const OTHER_WORDS = {
  'POST /tasks/:taskId/take': 'Took a task',
  'POST /ward-board/handovers': 'Handed over a ward',
  'POST /ward-board/handovers/:handoverId/take': 'Took over a ward',
};

/** Changes nobody needs to look up or that are kept elsewhere, and people's own notes and reports. */
export const NOT_WRITTEN = [
  'POST /notifications/read',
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
 * own details. Never for anything medical.
 */
const KEPT = [
  /^\/hr(?!\/me\/clock$)(\/|$)/, // leaving may bring a report on the day, for the admins to read
  // Testimonials and messages may tell of an illness, and go for good; pages keep their own versions
  /^\/website(?!\/(testimonials|messages|pages|posts))(\/|$)/,
  /^\/(staff|doctors|departments|services|tax-rules|insurers|wards|beds|accounts|purchasing|licences|equipment|letterhead|limits)(\/|$)/,
  /^\/(lab\/(tests|controls|outside-labs)|imaging\/studies|theatre\/rooms|pharmacy\/(medicines|stock|write-offs|controlled|safety))(\/|$)/,
  /^\/patients(\/:patientId)?$/,
];
export const keepsDetails = (path) => KEPT.some((pattern) => pattern.test(path));
