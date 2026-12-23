import { Router } from 'express';
import { LISTS } from '../config/listColumns.js';
import * as lists from '../controllers/hospital/listImport.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { receiveDocument } from '../middleware/upload.js';

/** Bringing a hospital's lists in from a file, and taking them out. Mounted at /api/hospital/lists, behind its guards. */
const router = Router();

router.use(requirePermission('list:transfer'));
router.get('/', lists.getLists);
router.get('/imports', lists.getImports);
for (const key of Object.keys(LISTS)) {
  router.get(`/${key}/file`, lists.getFile(key));
  router.get(`/${key}/empty/file`, lists.getEmptyFile(key));
  router.post(`/${key}/check`, receiveDocument, lists.checkFile(key)); // only looks
  router.post(`/${key}`, receiveDocument, lists.bringIn(key));
}

export default router;
