/**
 * What the audit log keeps (middleware/audit.js). Every change that went through is
 * written, with the sentence the person was shown. Reading is only written for what
 * is listed here: someone's medical record, or a paper of theirs.
 */

export const OPENINGS = {
  'GET /records/:patientId': 'Opened the record',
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

/** Changes nobody needs to look up, and people's own notes. */
export const NOT_WRITTEN = [
  'POST /notifications/read',
  'POST /appointments/:appointmentId/check-medicines',
  'POST /admissions/:admissionId/check-medicines',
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
  /^\/(staff|doctors|departments|services|tax-rules|insurers|wards|beds|hr|accounts|purchasing|licences|equipment|letterhead|limits)(\/|$)/,
  /^\/(lab\/(tests|controls|outside-labs)|imaging\/studies|theatre\/rooms|pharmacy\/(medicines|stock|write-offs|controlled|safety))(\/|$)/,
  /^\/patients(\/:patientId)?$/,
];
export const keepsDetails = (path) => KEPT.some((pattern) => pattern.test(path));
