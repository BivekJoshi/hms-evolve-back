import { KybStatus } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import {
  bankAccountOrder,
  hospitalPlanSelect,
  publicBankAccountSelect,
  publicDocumentSelect,
  publicHospitalSelect,
} from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { correctPrinted, shapeKyb } from '../hospital/kyb.service.js';
import { notify } from '../hospital/notice.service.js';
import { isOnline } from '../hospital/website.service.js';

/**
 * The platform side of KYB: the review queue, and the decisions that move a
 * hospital to ACTIVE or send it back for changes.
 */

const MAX_REASON_LENGTH = 2000;

/** Oldest submission first: whoever has waited longest is reviewed next. */
const QUEUE_ORDER = {
  SUBMITTED: [{ submittedAt: 'asc' }],
  APPROVED: [{ reviewedAt: 'desc' }],
  REJECTED: [{ reviewedAt: 'desc' }],
};

export async function listKybQueue({ status = 'SUBMITTED' } = {}) {
  if (!Object.values(KybStatus).includes(status)) {
    throw ApiError.badRequest('Unknown KYB status');
  }

  const [rows, counts] = await Promise.all([
    prisma.hospitalKyb.findMany({
      where: { status },
      orderBy: QUEUE_ORDER[status] || [{ updatedAt: 'desc' }],
      select: {
        hospitalId: true,
        legalName: true,
        hospitalType: true,
        city: true,
        status: true,
        submittedAt: true,
        reviewedAt: true,
        updatedAt: true,
        hospital: { select: { name: true, status: true, billingCycle: true, plan: { select: { id: true, name: true } } } },
      },
    }),
    prisma.hospitalKyb.groupBy({ by: ['status'], _count: { _all: true } }),
  ]);

  return {
    rows,
    counts: Object.fromEntries(counts.map((row) => [row.status, row._count._all])),
  };
}

export async function getKybReview(hospitalId) {
  const kyb = await prisma.hospitalKyb.findUnique({
    where: { hospitalId: Number(hospitalId) },
    include: {
      hospital: {
        select: {
          ...publicHospitalSelect,
          ...hospitalPlanSelect,
          users: {
            where: { role: 'ADMIN' },
            select: { id: true, name: true, email: true },
            orderBy: { createdAt: 'asc' },
          },
        },
      },
      reviewedBy: { select: { id: true, name: true } },
    },
  });
  if (!kyb) throw ApiError.notFound('No verification found for this hospital');

  const [documents, bankAccounts] = await Promise.all([
    prisma.hospitalDocument.findMany({
      where: { hospitalId: kyb.hospitalId },
      select: publicDocumentSelect,
      orderBy: { createdAt: 'asc' },
    }),
    prisma.hospitalBankAccount.findMany({
      where: { hospitalId: kyb.hospitalId },
      select: publicBankAccountSelect,
      orderBy: bankAccountOrder,
    }),
  ]);

  // The plan is shown with the dossier, not repeated inside `hospital`.
  const { plan, billingCycle, ...hospital } = kyb.hospital;
  return shapeKyb({ ...kyb, hospital }, documents, bankAccounts, { ...hospital, plan, billingCycle });
}

async function findDossier(hospitalId) {
  const kyb = await prisma.hospitalKyb.findUnique({
    where: { hospitalId: Number(hospitalId) },
    select: { hospitalId: true, status: true },
  });
  if (!kyb) throw ApiError.notFound('No verification found for this hospital');
  return kyb;
}

const notSubmitted = () => ApiError.badRequest('Only a submitted verification can be reviewed', { code: 'KYB_NOT_SUBMITTED' });

async function findSubmitted(hospitalId) {
  const kyb = await findDossier(hospitalId);
  if (kyb.status !== 'SUBMITTED') throw notSubmitted();
  return kyb;
}

/** Write a decision and what it makes of the hospital. Of two at the same moment the first counts. */
const decide = (hospitalId, kyb, hospital) =>
  prisma.$transaction(async (tx) => {
    const { count } = await tx.hospitalKyb.updateMany({ where: { hospitalId, status: 'SUBMITTED' }, data: kyb });
    if (!count) throw notSubmitted();
    await tx.hospital.update({ where: { id: hospitalId }, data: hospital });
  });

/** Approve: dossier APPROVED and hospital ACTIVE together. Its web page opens with that, which its admins are told. */
export async function approveKyb(hospitalId, reviewerId) {
  const kyb = await findSubmitted(hospitalId);

  // Hospitals subscribe to a plan; one that submitted before plans existed is sent back to choose.
  const hospital = await prisma.hospital.findUnique({ where: { id: kyb.hospitalId }, select: { planId: true } });
  if (!hospital?.planId) {
    throw ApiError.badRequest('This hospital has not chosen a subscription plan. Send it back so it can choose one.', {
      code: 'PLAN_REQUIRED',
    });
  }

  const now = new Date();

  await decide(
    kyb.hospitalId,
    { status: 'APPROVED', reviewedById: reviewerId, reviewedAt: now, rejectionReason: null },
    { status: 'ACTIVE', activatedAt: now },
  );
  await notify({ hospitalId: kyb.hospitalId, id: reviewerId }, {
    roles: ['ADMIN'],
    text: `Your hospital is verified. ${isOnline(null) ? 'Its web page is online now: see what it says.' : 'Its web page is ready for you to put online.'}`,
    page: 'WEBSITE',
  });

  return getKybReview(kyb.hospitalId);
}

/** Send back with a reason. The hospital returns to PENDING_KYB and can fix and resubmit. */
export async function rejectKyb(hospitalId, reason, reviewerId) {
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (!cleanReason) {
    throw ApiError.badRequest('Say what needs to change, so the hospital knows what to fix');
  }
  if (cleanReason.length > MAX_REASON_LENGTH) {
    throw ApiError.badRequest(`Keep the reason under ${MAX_REASON_LENGTH} characters`);
  }

  const kyb = await findSubmitted(hospitalId);

  await decide(
    kyb.hospitalId,
    { status: 'REJECTED', reviewedById: reviewerId, reviewedAt: new Date(), rejectionReason: cleanReason },
    { status: 'PENDING_KYB' },
  );

  return getKybReview(kyb.hospitalId);
}

/**
 * Put right what stands on a verified hospital's papers and web page: a wrong name, street
 * or PAN. The hospital itself can't change these any more, so its admins are told.
 */
export async function correctHospital(hospitalId, body, reviewerId) {
  const kyb = await findDossier(hospitalId);
  if (kyb.status !== 'APPROVED') {
    throw ApiError.badRequest('This hospital can still change its details itself. Send them back if something is wrong.', { code: 'KYB_NOT_APPROVED' });
  }
  await correctPrinted(kyb.hospitalId, body);
  await notify({ hospitalId: kyb.hospitalId, id: reviewerId }, {
    roles: ['ADMIN'],
    text: 'We have corrected your hospital’s details. They stand on your papers and your web page from now on.',
    page: 'VERIFICATION',
  });
  return getKybReview(kyb.hospitalId);
}
