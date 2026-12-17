import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { isId, readFlag, readText } from '../../utils/readBody.js';

/**
 * The two lists on a hospital's web page: questions patients often ask, and what people
 * said about the hospital. Both work alike, in the order the admin puts them. Every
 * change answers with the whole list, which is short.
 */

const MAX_ENTRIES = 50;

const FAQS = {
  table: prisma.faq,
  select: { id: true, question: true, answer: true, isActive: true },
  read: (body) => ({
    question: readText(body, 'question', 'The question', { maxLength: 255, required: true }),
    answer: readText(body, 'answer', 'The answer', { maxLength: 3000, required: true }),
  }),
  gone: 'This question is no longer on the list',
};

const TESTIMONIALS = {
  table: prisma.testimonial,
  select: { id: true, name: true, detail: true, text: true, isActive: true },
  read: (body) => ({
    name: readText(body, 'name', 'Name', { maxLength: 120, required: true }),
    detail: readText(body, 'detail', 'Who they are', { maxLength: 120 }),
    text: readText(body, 'text', 'What they said', { maxLength: 1000, required: true }),
  }),
  gone: 'This testimonial is no longer on the list',
};

function listOf({ table, select, read, gone }) {
  const list = (hospitalId, { activeOnly = false } = {}) =>
    table.findMany({ where: { hospitalId, ...(activeOnly ? { isActive: true } : {}) }, select, orderBy: [{ position: 'asc' }, { id: 'asc' }] });

  async function change(hospitalId, id, data) {
    const { count } = await table.updateMany({ where: { id, hospitalId }, data });
    if (!count) throw ApiError.notFound(gone);
    return list(hospitalId);
  }

  return {
    list,

    /** At the end. */
    async add(hospitalId, body) {
      const data = read(body);
      const { _count: count, _max: last } = await table.aggregate({ where: { hospitalId }, _count: true, _max: { position: true } });
      if (count >= MAX_ENTRIES) throw ApiError.conflict(`There is room for ${MAX_ENTRIES}. Delete one first.`, { code: 'LIST_FULL' });
      await table.create({ data: { ...data, hospitalId, position: (last.position ?? 0) + 1 }, select: { id: true } });
      return list(hospitalId);
    },

    edit: (hospitalId, id, body) => change(hospitalId, id, read(body)),

    /** Shown on the page, or kept for later. */
    show: (hospitalId, id, body) => change(hospitalId, id, { isActive: readFlag(body.isActive, 'isActive') }),

    async remove(hospitalId, id) {
      const { count } = await table.deleteMany({ where: { id, hospitalId } });
      if (!count) throw ApiError.notFound(gone);
      return list(hospitalId);
    },

    /** `{ ids }`: all of them, in their new order. */
    async order(hospitalId, body) {
      const ids = Array.isArray(body.ids) ? body.ids : [];
      const known = new Set((await list(hospitalId)).map((entry) => entry.id));
      if (!ids.every(isId) || new Set(ids).size !== ids.length || ids.length !== known.size || !ids.every((id) => known.has(id))) {
        throw ApiError.conflict('The list has changed meanwhile. Load the page again.', { code: 'LIST_CHANGED' });
      }
      await prisma.$transaction([
        prisma.$queryRaw`SELECT id FROM hospitals WHERE id = ${hospitalId} FOR NO KEY UPDATE`, // two people at once take turns
        ...ids.map((id, index) => table.updateMany({ where: { id, hospitalId }, data: { position: index + 1 } })),
      ]);
      return list(hospitalId);
    },
  };
}

export const faqs = listOf(FAQS);

const testimonialList = listOf(TESTIMONIALS);
export const testimonials = {
  ...testimonialList,
  /** Someone's name and words go on a public page only when they said yes. */
  add(hospitalId, body) {
    if (body.hasAgreed !== true) throw ApiError.badRequest('Ask the person first, and tick that they agreed');
    return testimonialList.add(hospitalId, body);
  },
};
