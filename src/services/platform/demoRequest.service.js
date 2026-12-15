import { env } from '../../config/env.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { paginate } from '../../utils/pagination.js';
import { readEmail, readFlag } from '../../utils/readBody.js';

/** Demos asked for on the landing page. */

const demoSelect = {
  id: true,
  email: true,
  createdAt: true,
  answeredAt: true,
  answeredBy: { select: { id: true, name: true } },
};

/** Asking again before anyone has answered changes nothing. */
export async function requestDemo(body) {
  if (env.singleHospital) throw ApiError.notFound('Demos are not given here');
  await prisma.demoRequest.createMany({ data: [{ email: readEmail(body) }], skipDuplicates: true });
}

/** Waiting ones first, the longest wait on top; then the answered ones, newest first. */
export const listDemoRequests = (query) =>
  paginate(query, {
    count: () => prisma.demoRequest.count(),
    find: (page) =>
      prisma.demoRequest.findMany({
        ...page,
        select: demoSelect,
        orderBy: [{ answeredAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'asc' }],
      }),
  });

/** Mark a request answered, or open again after a wrong click. */
export async function answerDemoRequest(id, body, userId) {
  const answered = readFlag(body.answered, 'Answered');
  const data = answered ? { answeredAt: new Date(), answeredById: userId } : { answeredAt: null, answeredById: null };
  try {
    return await prisma.demoRequest.update({ where: { id }, data, select: demoSelect });
  } catch (error) {
    if (error.code === 'P2002') throw ApiError.conflict('This address has asked again since, and that request is still open.');
    throw error;
  }
}
