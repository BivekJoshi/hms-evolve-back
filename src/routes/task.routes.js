import { Router } from 'express';
import { addTask, close, getPeople, getTasks, handAllOver, pass, take } from '../controllers/hospital/task.controller.js';
import { idParam } from '../middleware/idParam.js';

/**
 * Tasks. Mounted at /api/hospital/tasks, behind its guards. For everyone who works
 * here; whose tasks a person sees is decided in task.service.js.
 */
const router = Router();
router.param('taskId', idParam);

router.get('/', getTasks);
router.get('/people', getPeople);
router.post('/', addTask);
router.post('/hand-over', handAllOver);
router.post('/:taskId/take', take);
router.post('/:taskId/pass', pass);
router.post('/:taskId/close', close);

export default router;
