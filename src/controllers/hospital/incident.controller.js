import * as complaints from '../../services/hospital/complaint.service.js';
import * as incidents from '../../services/hospital/incident.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Incidents reported by the staff, and what patients and families say. */

const list = (read) =>
  asyncHandler(async (req, res) => {
    res.status(200).json({ success: true, ...(await read(req)) });
  });

/** GET /incidents/options: who will read a report, and who can be named in one. */
export const getOptions = list(async (req) => ({ readers: await incidents.listReaders(req.hospital.id), staff: await incidents.listStaffNames(req.hospital.id) }));
export const getMine = list((req) => incidents.listMine(req.user, req.query));
export const getIncidents = list(async (req) => ({ ...(await incidents.listIncidents(req.user, req.query)), mine: await incidents.countToLookInto(req.user) }));
export const getFigures = list((req) => complaints.getFigures(req.hospital.id));
export const getIncident = list(async (req) => ({ incident: await incidents.getIncident(req.user, Number(req.params.incidentId)) }));

const taken = (save) =>
  asyncHandler(async (req, res) => {
    await save(req.user, req.body || {});
    res.status(201).json({ success: true, message: 'Incident reported' });
  });
export const postIncident = taken(incidents.report);
/** The answer names nothing, and the audit log leaves this address out (config/audit.js). */
export const postUnnamed = taken(incidents.reportUnnamed);

const answer = (status, message, change) =>
  asyncHandler(async (req, res) => {
    const id = Number(req.params.incidentId);
    await change(req.user, id, req.body || {});
    res.status(status).json({ success: true, message, incident: await incidents.getIncident(req.user, id) });
  });
export const postAssign = answer(200, 'Asked to look into it', incidents.assign);
export const postFinding = answer(201, 'Finding saved', incidents.addFinding);
export const postTask = answer(201, 'Task given', incidents.addTask);
export const postClose = answer(200, 'Incident closed', incidents.closeIncident);
export const postReopen = answer(200, 'Incident opened again', incidents.reopenIncident);

export const getComplaints = list((req) => complaints.listComplaints(req.user, req.query));
export const getComplaintOptions = list((req) => complaints.getComplaintOptions(req.hospital.id));
export const getComplaint = list(async (req) => ({ complaint: await complaints.getComplaint(req.user, Number(req.params.complaintId)) }));
export const postComplaint = asyncHandler(async (req, res) => {
  const id = await complaints.takeComplaint(req.user, req.body || {});
  res.status(201).json({ success: true, message: req.body.isPraise ? 'Praise written down' : 'Complaint written down', complaint: await complaints.getComplaint(req.user, id) });
});
export const postEntry = asyncHandler(async (req, res) => {
  const id = Number(req.params.complaintId);
  await complaints.writeOnComplaint(req.user, id, req.body || {});
  res.status(201).json({ success: true, message: { NOTE: 'Note on a complaint saved', ANSWER: 'Complaint answered', CLOSED: 'Complaint closed', REOPENED: 'Complaint opened again' }[req.body.kind], complaint: await complaints.getComplaint(req.user, id) });
});
