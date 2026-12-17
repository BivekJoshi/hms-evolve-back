import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { paginate } from '../../utils/pagination.js';
import { readEmail, readFlag, readText } from '../../utils/readBody.js';
import { toPhone, toPlainDigits } from '../../utils/search.js';
import { notify } from './notice.service.js';

/** What visitors of the web page write to the hospital, and that someone answered them. */

const MAX_OPEN = 1000; // more than anyone reads: somebody is flooding the form

const messageSelect = { id: true, name: true, phone: true, email: true, text: true, createdAt: true, answeredAt: true, answeredBy: { select: { id: true, name: true } } };

const openWhere = (hospitalId) => ({ hospitalId, answeredAt: null });
export const countOpenMessages = (hospitalId) => prisma.siteMessage.count({ where: openWhere(hospitalId) });

/** `{ name, phone, email, text }` from a visitor. `website` is a field people don't see, and only programs fill in. */
export async function sendMessage(hospitalId, body) {
  const data = {
    name: readText(body, 'name', 'Your name', { maxLength: 120, required: true }),
    phone: readText(body, 'phone', 'Your phone number', { maxLength: 50, required: true }),
    email: readText(body, 'email', 'Email', { maxLength: 255 }) && readEmail(body),
    text: readText(body, 'text', 'Your message', { maxLength: 2000, required: true }),
  };
  if ((toPlainDigits(data.phone).match(/\d/g) ?? []).length < 6) throw ApiError.badRequest('Write a phone number we can call');
  data.phone = toPhone(data.phone) ?? data.phone;
  if (body.website) return;
  const open = await countOpenMessages(hospitalId);
  if (open >= MAX_OPEN) throw ApiError.conflict('We can’t take messages here at the moment. Please call us.');
  await prisma.siteMessage.create({ data: { hospitalId, ...data }, select: { id: true } });
  await notify({ hospitalId, id: 0 }, { roles: ['ADMIN'], text: 'Someone wrote to you through your web page', page: 'WEBSITE_MESSAGES' });
}

/** Those nobody has answered first, the longest wait on top; then the answered ones, newest first. */
export const listMessages = (hospitalId, query) =>
  paginate(query, {
    count: () => prisma.siteMessage.count({ where: { hospitalId } }),
    find: (page) => prisma.siteMessage.findMany({ where: { hospitalId }, ...page, select: messageSelect, orderBy: [{ answeredAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'asc' }] }),
  });

/** `{ isAnswered }`; false opens it again after a wrong click. */
export async function answerMessage(user, id, body) {
  const data = readFlag(body.isAnswered, 'isAnswered') ? { answeredAt: new Date(), answeredById: user.id } : { answeredAt: null, answeredById: null };
  const { count } = await prisma.siteMessage.updateMany({ where: { id, hospitalId: user.hospitalId }, data });
  if (!count) throw ApiError.notFound('This message is no longer here');
}

export async function removeMessage(hospitalId, id) {
  const { count } = await prisma.siteMessage.deleteMany({ where: { id, hospitalId } });
  if (!count) throw ApiError.notFound('This message is no longer here');
}
