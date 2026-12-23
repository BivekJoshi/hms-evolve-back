import * as donors from '../../services/hospital/bloodDonor.service.js';
import * as groups from '../../services/hospital/bloodGroup.service.js';
import * as requests from '../../services/hospital/bloodRequest.service.js';
import * as setup from '../../services/hospital/bloodSetup.service.js';
import * as units from '../../services/hospital/bloodUnit.service.js';
import * as bedside from '../../services/hospital/transfusion.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** The blood bank, and blood on a patient's page. A change answers with what it was about, as it is now. */

const idOf = (req, name) => Number(req.params[name]);
const list = (read) =>
  asyncHandler(async (req, res) => {
    res.status(200).json({ success: true, ...(await read(req)) });
  });

export const getStock = list(async (req) => ({ stock: await units.getStock(req.hospital.id) }));

// What the hospital settles

const readSetup = async (req) => ({ setup: await setup.getSetup(req.hospital.id) });
const settle = (status, message, change) =>
  asyncHandler(async (req, res) => {
    const said = await change(req.hospital.id, req.body || {}, req);
    res.status(status).json({ success: true, message: said ?? message, ...(await readSetup(req)) });
  });
export const getSetup = list(readSetup);
export const putRules = settle(200, 'Saved', setup.saveRules);
export const putComponent = settle(200, 'Saved', setup.saveComponent);
export const postTest = settle(201, 'Test added', setup.addScreeningTest);
export const patchTest = settle(200, 'Saved', (hospitalId, body, req) => setup.turnScreeningTest(hospitalId, idOf(req, 'screenTestId'), body));

// Donors

export const getDonors = list((req) => donors.listDonors(req.hospital.id, req.query));
export const getDonor = list(async (req) => ({ donor: await donors.getDonor(req.hospital.id, idOf(req, 'donorId')) }));
const withDonor = (status, message, change) =>
  asyncHandler(async (req, res) => {
    const id = await change(req.user, req.body || {}, req);
    res.status(status).json({ success: true, message, donor: await donors.getDonor(req.hospital.id, id) });
  });
export const postDonor = withDonor(201, 'Donor registered', donors.addDonor);
export const putDonor = withDonor(200, 'Saved', (user, body, req) => donors.changeDonor(user, idOf(req, 'donorId'), body));
export const postDonation = withDonor(201, 'Donation written down', (user, body, req) => donors.addDonation(user, idOf(req, 'donorId'), body));
export const postBar = withDonor(201, 'No blood is taken from this donor now', (user, body, req) => donors.barDonor(user, idOf(req, 'donorId'), body));
export const endBar = withDonor(200, 'This donor may give again', (user, body, req) => donors.freeDonor(user, idOf(req, 'donorId'), idOf(req, 'barId'), body));

// Units

export const getUnits = list((req) => units.listUnits(req.hospital.id, req.query));
export const getUnit = list(async (req) => ({ unit: await units.getUnit(req.hospital.id, idOf(req, 'bloodUnitId')) }));
/** `change` may answer with a message of its own, or the id of another unit than the one in the address. */
const withUnit = (status, message, change) =>
  asyncHandler(async (req, res) => {
    const outcome = await change(req.user, idOf(req, 'bloodUnitId'), req.body || {}, req);
    const unit = await units.getUnit(req.hospital.id, outcome?.id ?? idOf(req, 'bloodUnitId'));
    res.status(status).json({ success: true, message: outcome?.message ?? message, unit });
  });
export const postUnit = withUnit(201, 'Unit added', (user, id, body) => units.receiveUnit(user, body));
export const postResults = withUnit(201, 'Results saved', units.addResults);
export const postGroup = withUnit(201, 'Group saved', async (user, id, body) => {
  const { isDifferent } = await units.confirmGroup(user, id, body);
  return isDifferent ? { message: 'Saved. The group is not the same as last time: measure it once more' } : null;
});
export const postClear = withUnit(200, 'Unit cleared', units.clearUnit);
export const postHold = withUnit(201, 'Unit held back', units.holdUnit);
export const endHold = withUnit(200, 'Unit let go', (user, id, body, req) => units.endHold(user, id, idOf(req, 'holdId'), body));
export const postBack = withUnit(200, 'Unit is on the shelf again', units.putBack);
export const postPlace = withUnit(200, 'Saved', units.moveUnit);
export const postDiscard = withUnit(200, 'Unit thrown away', units.discardUnit);
export const postLook = asyncHandler(async (req, res) => {
  const unitId = await bedside.lookAtReaction(req.user, idOf(req, 'reactionId'), req.body || {});
  res.status(200).json({ success: true, message: 'Finding saved', unit: await units.getUnit(req.hospital.id, unitId) });
});

// Patients' groups

export const getSamples = list((req) => groups.listSamples(req.user, req.query));
const withPatient = (status, message, change) =>
  asyncHandler(async (req, res) => {
    const patient = await change(req);
    res.status(status).json({ success: true, message: `${message}: ${patient.name}, patient ${patient.patientNo}`, patient });
  });
export const postSample = withPatient(201, 'Sample saved', (req) => groups.addSample(req.user, req.body || {}));
export const cancelSample = withPatient(200, 'Sample cancelled', (req) => groups.cancelSample(req.user, idOf(req, 'bloodSampleId'), req.body || {}));

// Requests, as the laboratory works on them

export const getRequests = list((req) => requests.listRequests(req.user, req.query));
export const getRequest = list(async (req) => ({ request: await requests.getRequest(req.user, idOf(req, 'bloodRequestId')) }));
const withRequest = (status, message, change) =>
  asyncHandler(async (req, res) => {
    const outcome = await change(req.user, req.body || {}, req);
    const request = await requests.getRequest(req.user, outcome?.requestId ?? outcome ?? idOf(req, 'bloodRequestId'));
    res.status(status).json({ success: true, message: outcome?.more ? `${message}. ${outcome.more}` : message, request });
  });
export const postMatch = withRequest(201, 'Match saved', (user, body, req) => requests.matchUnit(user, idOf(req, 'bloodRequestId'), body));
export const postRelease = withRequest(201, 'Given out without a crossmatch', (user, body, req) => requests.releaseAtOnce(user, idOf(req, 'bloodRequestId'), body));
export const postCancel = withRequest(200, 'Request cancelled', (user, body, req) => requests.cancelByLab(user, idOf(req, 'bloodRequestId'), body));
export const postIssue = withRequest(201, 'Given out', (user, body, req) => requests.issueUnit(user, idOf(req, 'matchId'), body));
export const postLetGo = withRequest(200, 'Unit is free again', (user, body, req) => requests.letGo(user, idOf(req, 'matchId'), body));
export const postReturn = withRequest(200, 'Unit brought back', (user, body, req) => requests.takeBack(user, idOf(req, 'matchId'), body));

// On a patient's page

export const getBlood = list(async (req) => ({ section: await bedside.readBlood(req.user, idOf(req, 'patientId')) }));
const withSection = (status, message, change, name) =>
  asyncHandler(async (req, res) => {
    const patientId = idOf(req, 'patientId');
    await change(req.user, patientId, ...(name ? [idOf(req, name)] : []), req.body || {});
    res.status(status).json({ success: true, message, section: await bedside.readBlood(req.user, patientId) });
  });
export const askForBlood = withSection(201, 'Asked the blood bank', requests.askForBlood);
export const getFitting = list(async (req) => bedside.listFittingFor(req.user, idOf(req, 'patientId'), idOf(req, 'bloodRequestId')));
export const decide = withSection(201, 'Decision saved', requests.decide, 'bloodRequestId');
export const cancelAsked = withSection(200, 'Request cancelled', requests.cancelByDoctor, 'bloodRequestId');
export const takeAtOnce = withSection(201, 'Taken without a crossmatch', bedside.releaseByDoctor, 'bloodRequestId');
export const startBlood = withSection(201, 'Blood started', bedside.startTransfusion, 'matchId');
export const readDuring = withSection(201, 'Readings saved', bedside.readDuring, 'matchId');
export const endBlood = withSection(200, 'Blood ended', bedside.endTransfusion, 'matchId');
export const reportReaction = withSection(201, 'Reaction reported to the laboratory and the doctor', bedside.reportReaction, 'matchId');
