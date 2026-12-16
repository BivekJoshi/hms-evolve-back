import { Router } from 'express';
import { getHealth } from '../controllers/health.controller.js';
import { getOfferedPlans } from '../controllers/plan.controller.js';
import { getBoard } from '../controllers/hospital/queue.controller.js';
import * as site from '../controllers/hospital/site.controller.js';
import { askForDemo } from '../controllers/platform/demoRequest.controller.js';
import { boardLimiter, publicFormLimiter, siteLimiter } from '../middleware/rateLimit.js';
import authRoutes from './auth.routes.js';
import hospitalRoutes from './hospital.routes.js';
import platformRoutes from './platform.routes.js';

const router = Router();

// Open to anyone
router.get('/health', getHealth);
router.get('/plans', getOfferedPlans);
router.get('/board/:boardCode', boardLimiter, getBoard);
router.get('/sites/:slug', siteLimiter, site.getSite);
router.get('/sites/:slug/logo', siteLimiter, site.getSiteLogo);
router.get('/sites/:slug/cover', siteLimiter, site.getSiteCover);
router.get('/sites/:slug/files/:key', siteLimiter, site.getSiteFile);
router.get('/sites/:slug/pages/:page', siteLimiter, site.getSitePage);
router.get('/sites/:slug/news', siteLimiter, site.getSiteNews);
router.get('/sites/:slug/news/:post', siteLimiter, site.getSitePost);
router.post('/sites/:slug/messages', publicFormLimiter, site.postSiteMessage);
router.get('/site-domain', site.checkDomain);
router.post('/demo-requests', publicFormLimiter, askForDemo);

router.use('/auth', authRoutes);
router.use('/hospital', hospitalRoutes);
router.use('/platform', platformRoutes);

export default router;
