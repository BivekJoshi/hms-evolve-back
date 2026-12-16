import { Router } from 'express';
import * as website from '../controllers/hospital/website.controller.js';
import * as content from '../controllers/hospital/websiteContent.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';
import { receiveDocument } from '../middleware/upload.js';

/** A verified hospital's own web page. Mounted at /api/hospital/website, behind its guards. */
const router = Router();
for (const param of ['faqId', 'testimonialId', 'pageId', 'postId', 'fileId', 'messageId']) router.param(param, idParam);

router.use(requirePermission('website:manage'));
router.get('/', website.getWebsite);
router.put('/', website.putWebsite);
router.patch('/', website.publishWebsite);
router.get('/overview', website.getOverview);
router.put('/look', website.putLook);
router.put('/links', website.putLinks);
router.get('/cover', website.getPreviewCover);
router.put('/cover', receiveDocument, website.putCover);
router.delete('/cover', website.deleteCover);

router.get('/preview', website.getPreview);
router.get('/preview/pages/:slug', website.getPreviewPage);
router.get('/preview/news', website.getPreviewNews);
router.get('/preview/news/:slug', website.getPreviewPost);

router.get('/pages', content.getPages);
router.post('/pages', content.postPage);
router.post('/pages/starters', content.postStarters);
router.get('/pages/:pageId', content.getPage);
router.put('/pages/:pageId', content.putPage);
router.delete('/pages/:pageId', content.deletePage);
router.post('/pages/:pageId/publish', content.publishPage);
router.post('/pages/:pageId/unpublish', content.unpublishPage);
router.post('/pages/:pageId/restore', content.restorePage);

router.get('/posts', content.getPosts);
router.post('/posts', content.postPost);
router.get('/posts/:postId', content.getPost);
router.put('/posts/:postId', content.putPost);
router.delete('/posts/:postId', content.deletePost);

router.get('/files', content.getFiles);
router.post('/files', receiveDocument, content.postFile);
router.get('/files/:fileKey', content.openFile);
router.put('/files/:fileId', content.putFile);
router.delete('/files/:fileId', content.deleteFile);

router.get('/messages', content.getMessages);
router.patch('/messages/:messageId', content.patchMessage);
router.delete('/messages/:messageId', content.deleteMessage);

router.get('/faqs', website.faqs.get);
router.post('/faqs', website.faqs.add);
router.put('/faqs/order', website.faqs.order);
router.put('/faqs/:faqId', website.faqs.edit);
router.patch('/faqs/:faqId', website.faqs.show);
router.delete('/faqs/:faqId', website.faqs.remove);

router.get('/testimonials', website.testimonials.get);
router.post('/testimonials', website.testimonials.add);
router.put('/testimonials/order', website.testimonials.order);
router.put('/testimonials/:testimonialId', website.testimonials.edit);
router.patch('/testimonials/:testimonialId', website.testimonials.show);
router.delete('/testimonials/:testimonialId', website.testimonials.remove);

export default router;
