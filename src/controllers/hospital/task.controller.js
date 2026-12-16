import { closeTask, giveTask, handOver, listPatientTasks, listPeople, listTasks, passTask, takeTask } from '../../services/hospital/task.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Tasks people give each other. The page reads its lists again after a change. */

const answer = (message, change) =>
  asyncHandler(async (req, res) => {
    await change(req.user, Number(req.params.taskId), req.body || {});
    res.status(200).json({ success: true, message });
  });

/** GET /tasks?list=MINE|ROLE|GIVEN|CLOSED&page= */
export const getTasks = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listTasks(req.user, req.query)) });
});

/** GET /records/:patientId/tasks — what is still to do about one patient. */
export const getPatientTasks = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, tasks: await listPatientTasks(req.user, Number(req.params.patientId)) });
});

/** GET /tasks/people — who a task can be given to. */
export const getPeople = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, people: await listPeople(req.user) });
});

/** POST /tasks — `{ title, assigneeId | role, patientId, dueOn, isUrgent, note, requestKey }` */
export const addTask = asyncHandler(async (req, res) => {
  const { patient } = await giveTask(req.user, req.body || {});
  res.status(201).json({ success: true, message: 'Task given', patient });
});
export const take = answer('The task is yours', takeTask);
export const pass = answer('Task passed on', passTask);
/** POST /tasks/:taskId/close — `{ status: "DONE" | "CANCELLED", result }` */
export const close = answer('Task closed', closeTask);
/** POST /tasks/hand-over — `{ assigneeId | role }`, all of mine, or those in `taskIds`. */
export const handAllOver = asyncHandler(async (req, res) => {
  const count = await handOver(req.user, req.body || {});
  res.status(200).json({ success: true, message: `${count === 1 ? '1 task' : `${count} tasks`} handed over` });
});
