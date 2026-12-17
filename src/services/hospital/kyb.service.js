import { BillingCycle, HospitalType } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import {
  bankAccountOrder,
  hospitalPlanSelect,
  publicBankAccountSelect,
  publicDocumentSelect,
} from '../../lib/selects.js';
import { kybFiles, sniffDocument } from '../../lib/documentFile.js';
import { ApiError } from '../../utils/ApiError.js';
import { EMAIL_PATTERN, isId, readText } from '../../utils/readBody.js';
import { toPlan } from '../platform/plan.service.js';

/**
 * The hospital's verification dossier (KYB): the wizard saves it step by step,
 * then submits it for a platform admin to approve or send back.
 *
 *   NOT_STARTED / IN_PROGRESS / REJECTED  editable by the hospital admin
 *   SUBMITTED                             frozen while under review
 *   APPROVED                              frozen; the hospital is ACTIVE
 */

/** Fields a hospital must fill in before it can submit. */
export const REQUIRED_KYB_FIELDS = [
  ['legalName', 'Registered legal name'],
  ['hospitalType', 'Hospital type'],
  ['registrationNo', 'Registration number'],
  ['licenseNo', 'Operating licence number'],
  ['panVat', 'PAN / VAT number'],
  ['bedCount', 'Number of beds'],
  ['country', 'Country'],
  ['city', 'City'],
  ['street', 'Street address'],
  ['authorizedPersonName', 'Authorized person'],
  ['designation', 'Designation'],
  ['email', 'Contact email'],
  ['phone', 'Contact phone'],
];

/** Text fields the wizard may write, with their column length. */
const TEXT_FIELDS = {
  legalName: 255,
  registrationNo: 120,
  licenseNo: 120,
  panVat: 120,
  country: 120,
  province: 120,
  city: 120,
  street: 255,
  postalCode: 30,
  authorizedPersonName: 255,
  designation: 120,
  email: 255,
  phone: 50,
};

const FIELD_LABELS = Object.fromEntries(REQUIRED_KYB_FIELDS);
const MAX_BEDS = 100000;

/** Documents a hospital can upload, and the ones it must upload to submit. */
export const DOCUMENT_TYPES = ['REGISTRATION', 'HEALTH_LICENSE', 'PAN_VAT', 'ID_PROOF', 'BANK_PROOF', 'OTHER'];
export const REQUIRED_DOCUMENTS = [
  ['REGISTRATION', 'Registration certificate'],
  ['HEALTH_LICENSE', 'Operating licence'],
];
const MAX_DOCUMENTS = 20;

const EDITABLE_STATUSES = new Set(['NOT_STARTED', 'IN_PROGRESS', 'REJECTED']);

function missingFields(kyb) {
  return REQUIRED_KYB_FIELDS.filter(([field]) => !String(kyb?.[field] ?? '').trim()).map(
    ([field, label]) => ({ field, label }),
  );
}

function missingDocuments(documents) {
  const uploaded = new Set(documents.map((doc) => doc.type));
  return REQUIRED_DOCUMENTS.filter(([type]) => !uploaded.has(type)).map(([type, label]) => ({
    type,
    label,
  }));
}

/**
 * The dossier as the client reads it: what is filled in, what is missing, the
 * files, the bank accounts and the chosen plan. The last argument is what lives on
 * the hospital, not the dossier, because it outlasts verification: the name and
 * phone number people see, and the plan (hospitalPlanSelect).
 */
export function shapeKyb(kyb, documents, bankAccounts, { name, phone = null, plan = null, billingCycle = 'MONTHLY' } = {}) {
  const missing = missingFields(kyb);
  if (!plan) missing.push({ field: 'plan', label: 'Subscription plan' });

  return {
    ...kyb,
    hospitalName: name,
    hospitalPhone: phone,
    documents,
    bankAccounts,
    plan: toPlan(plan),
    billingCycle,
    missing,
    missingDocuments: missingDocuments(documents),
    canEdit: EDITABLE_STATUSES.has(kyb.status),
  };
}

async function loadKyb(hospitalId) {
  const [kyb, documents, bankAccounts, hospital] = await Promise.all([
    prisma.hospitalKyb.upsert({
      // Created at signup; upsert covers a hospital made some other way.
      where: { hospitalId },
      update: {},
      create: { hospitalId },
    }),
    prisma.hospitalDocument.findMany({
      where: { hospitalId },
      select: publicDocumentSelect,
      orderBy: { createdAt: 'asc' },
    }),
    prisma.hospitalBankAccount.findMany({
      where: { hospitalId },
      select: publicBankAccountSelect,
      orderBy: bankAccountOrder,
    }),
    prisma.hospital.findUnique({ where: { id: hospitalId }, select: { name: true, phone: true, ...hospitalPlanSelect } }),
  ]);
  return { kyb, documents, bankAccounts, hospital };
}

/** The first change to a fresh dossier moves it to IN_PROGRESS. */
async function markStarted(hospitalId, kyb) {
  if (kyb.status === 'NOT_STARTED') {
    await prisma.hospitalKyb.update({ where: { hospitalId }, data: { status: 'IN_PROGRESS' } });
  }
}

function assertEditable(kyb) {
  if (kyb.status === 'SUBMITTED') {
    throw ApiError.badRequest('Your verification is under review. Wait for the outcome before making changes.', {
      code: 'KYB_UNDER_REVIEW',
    });
  }
  if (kyb.status === 'APPROVED') {
    throw ApiError.badRequest('Your hospital is already verified. These details can no longer be changed.', {
      code: 'KYB_APPROVED',
    });
  }
}

export async function getKyb(hospitalId) {
  const { kyb, documents, bankAccounts, hospital } = await loadKyb(hospitalId);
  return shapeKyb(kyb, documents, bankAccounts, hospital);
}

/** Turn the request body into column values, refusing anything malformed. */
function readKybBody(body) {
  const data = {};

  for (const [field, maxLength] of Object.entries(TEXT_FIELDS)) {
    if (body[field] === undefined) continue;
    if (body[field] !== null && typeof body[field] !== 'string') {
      throw ApiError.badRequest(`${FIELD_LABELS[field] || field} must be text`);
    }
    const value = (body[field] ?? '').trim();
    if (value.length > maxLength) {
      throw ApiError.badRequest(`${FIELD_LABELS[field] || field} must be ${maxLength} characters or fewer`);
    }
    data[field] = value || null;
  }

  if (data.email && !EMAIL_PATTERN.test(data.email)) {
    throw ApiError.badRequest('Enter a valid contact email address');
  }

  if (body.hospitalType !== undefined) {
    const type = body.hospitalType || null;
    if (type !== null && !Object.values(HospitalType).includes(type)) {
      throw ApiError.badRequest('Choose a hospital type from the list');
    }
    data.hospitalType = type;
  }

  if (body.bedCount !== undefined) {
    if (body.bedCount === null || body.bedCount === '') {
      data.bedCount = null;
    } else {
      const beds = Number(body.bedCount);
      if (!Number.isInteger(beds) || beds < 1 || beds > MAX_BEDS) {
        throw ApiError.badRequest(`Number of beds must be a whole number from 1 to ${MAX_BEDS}`);
      }
      data.bedCount = beds;
    }
  }

  return data;
}

/** The name and phone number people see, as typed at signup or put right here. A hospital is never without a name. */
function readPublicDetails(body) {
  return {
    ...(body.hospitalName !== undefined && { name: readText(body, 'hospitalName', 'Hospital name', { maxLength: 255, required: true }) }),
    ...(body.hospitalPhone !== undefined && { phone: readText(body, 'hospitalPhone', 'Phone number for patients', { maxLength: 50 }) }),
  };
}

const store = (hospitalId, kyb, hospital) =>
  prisma.$transaction([
    prisma.hospitalKyb.update({ where: { hospitalId }, data: kyb }),
    prisma.hospital.update({ where: { id: hospitalId }, data: hospital }),
  ]);

/** Save wizard progress. Any subset of fields; only while the dossier is editable. */
export async function saveKyb(hospitalId, body = {}) {
  const { kyb: existing } = await loadKyb(hospitalId);
  assertEditable(existing);

  const data = readKybBody(body);
  const hospital = readPublicDetails(body);
  // A dossier sent back keeps its REJECTED status (and the reason) until it is
  // resubmitted, so the hospital can still read what to fix.
  if (existing.status === 'NOT_STARTED') data.status = 'IN_PROGRESS';

  await store(hospitalId, data, hospital);
  return getKyb(hospitalId);
}

/** What stands on a hospital's papers and web page. */
const PRINTED = ['hospitalName', 'hospitalType', 'panVat', 'street', 'city'];

/** Put any of that right after the hospital was verified, which only the platform may do (kybReview.service.js). Nothing of it may go missing. */
export async function correctPrinted(hospitalId, body) {
  const given = Object.fromEntries(PRINTED.filter((field) => body[field] !== undefined).map((field) => [field, body[field]]));
  const data = readKybBody(given);
  const empty = Object.keys(data).find((field) => !data[field]);
  if (empty) throw ApiError.badRequest(`${FIELD_LABELS[empty]} is required`);
  await store(hospitalId, data, readPublicDetails(given));
}

/**
 * Submit for review: dossier SUBMITTED and hospital KYB_SUBMITTED, in one
 * transaction so the review queue never disagrees with the hospital's status.
 */
export async function submitKyb(hospitalId) {
  const current = await getKyb(hospitalId);
  assertEditable(current);

  if (current.missing.length) {
    throw ApiError.badRequest(
      `Complete these first: ${current.missing.map((item) => item.label).join(', ')}`,
      { code: 'KYB_INCOMPLETE', missing: current.missing },
    );
  }
  if (current.missingDocuments.length) {
    throw ApiError.badRequest(
      `Upload these documents first: ${current.missingDocuments.map((item) => item.label).join(', ')}`,
      { code: 'KYB_DOCUMENTS_REQUIRED', missingDocuments: current.missingDocuments },
    );
  }

  await prisma.$transaction([
    prisma.hospitalKyb.update({
      where: { hospitalId },
      data: { status: 'SUBMITTED', submittedAt: new Date(), rejectionReason: null },
    }),
    prisma.hospital.update({ where: { id: hospitalId }, data: { status: 'KYB_SUBMITTED' } }),
  ]);

  return getKyb(hospitalId);
}

// -----------------------------------------------------------------------------
// Subscription plan
// -----------------------------------------------------------------------------

/**
 * Pick the plan and billing cycle, from the plans on offer. A hospital may keep
 * a plan that has since been turned off (and change its cycle), but can't
 * switch to one. After approval, a plan change is a billing matter, not KYB.
 */
export async function choosePlan(hospitalId, body = {}) {
  const { kyb, hospital } = await loadKyb(hospitalId);
  assertEditable(kyb);

  const planId = Number(body.planId);
  if (!isId(planId)) throw ApiError.badRequest('Choose a plan');

  const billingCycle = body.billingCycle ?? 'MONTHLY';
  if (!Object.values(BillingCycle).includes(billingCycle)) {
    throw ApiError.badRequest('Choose monthly or yearly billing');
  }

  const plan = await prisma.plan.findUnique({
    where: { id: planId },
    select: { id: true, name: true, isActive: true, priceYearly: true },
  });
  const keepingCurrent = hospital?.plan?.id === planId;
  if (!plan || (!plan.isActive && !keepingCurrent)) {
    throw ApiError.badRequest('That plan is no longer offered. Choose another.', { code: 'PLAN_UNAVAILABLE' });
  }
  if (billingCycle === 'YEARLY' && plan.priceYearly === null) {
    throw ApiError.badRequest(`The ${plan.name} plan is billed monthly only`);
  }

  await prisma.hospital.update({ where: { id: hospitalId }, data: { planId, billingCycle } });
  await markStarted(hospitalId, kyb);
  return getKyb(hospitalId);
}

// -----------------------------------------------------------------------------
// Documents
// -----------------------------------------------------------------------------

export async function addDocument(hospitalId, userId, { type, file }) {
  const { kyb, documents } = await loadKyb(hospitalId);
  assertEditable(kyb);

  if (!DOCUMENT_TYPES.includes(type)) throw ApiError.badRequest('Choose what kind of document this is');
  if (!file) throw ApiError.badRequest('Choose a file to upload');
  if (documents.length >= MAX_DOCUMENTS) {
    throw ApiError.badRequest(`You can upload up to ${MAX_DOCUMENTS} documents. Remove one to add another.`);
  }

  const detected = sniffDocument(file.buffer);
  if (!detected) throw ApiError.badRequest('Upload a PDF, JPG or PNG file');

  const storageKey = await kybFiles.save(hospitalId, file.buffer, detected.ext);
  return prisma.hospitalDocument.create({
    data: {
      hospitalId,
      type,
      storageKey,
      fileName: String(file.originalname || `document.${detected.ext}`).slice(0, 255),
      mimeType: detected.mime,
      sizeBytes: file.size,
      uploadedById: userId,
    },
    select: publicDocumentSelect,
  });
}

export async function deleteDocument(hospitalId, documentId) {
  const { kyb } = await loadKyb(hospitalId);
  assertEditable(kyb);

  const document = await prisma.hospitalDocument.findFirst({
    where: { id: Number(documentId), hospitalId },
  });
  if (!document) throw ApiError.notFound('Document not found');

  await prisma.hospitalDocument.delete({ where: { id: document.id } });
  await kybFiles.remove(document.storageKey);
}

/**
 * A document's file location, scoped to a hospital (hospital admins) or to any
 * hospital (pass `hospitalId: null`, platform admins).
 */
export async function findDocumentFile(documentId, { hospitalId }) {
  const document = await prisma.hospitalDocument.findFirst({
    where: { id: Number(documentId), ...(hospitalId ? { hospitalId } : {}) },
  });
  if (!document) throw ApiError.notFound('Document not found');
  return document;
}

// -----------------------------------------------------------------------------
// Bank accounts (optional, several allowed, exactly one primary when any exist)
// -----------------------------------------------------------------------------

const MAX_BANK_ACCOUNTS = 5;

const BANK_FIELDS = {
  bankName: ['Bank name', 255, true],
  branch: ['Branch', 255, false],
  accountName: ['Account name', 255, true],
  accountNo: ['Account number', 120, true],
};

function readBankAccountBody(body = {}) {
  const data = {};
  for (const [field, [label, maxLength, required]] of Object.entries(BANK_FIELDS)) {
    const raw = body[field];
    if (raw !== undefined && raw !== null && typeof raw !== 'string') {
      throw ApiError.badRequest(`${label} must be text`);
    }
    const value = (raw ?? '').trim();
    if (required && !value) throw ApiError.badRequest(`${label} is required`);
    if (value.length > maxLength) throw ApiError.badRequest(`${label} must be ${maxLength} characters or fewer`);
    data[field] = value || null;
  }
  if (body.isPrimary !== undefined && typeof body.isPrimary !== 'boolean') {
    throw ApiError.badRequest('isPrimary must be true or false');
  }
  return { data, makePrimary: body.isPrimary === true };
}

/** The same account number at the same bank, entered twice. */
function assertNotDuplicate(accounts, data, exceptId) {
  const sameBank = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const duplicate = accounts.find(
    (account) => account.id !== exceptId && account.accountNo === data.accountNo && sameBank(account.bankName, data.bankName),
  );
  if (duplicate) throw ApiError.conflict('This account is already added');
}

async function findOwnBankAccount(hospitalId, accountId) {
  const account = await prisma.hospitalBankAccount.findFirst({
    where: { id: Number(accountId), hospitalId },
  });
  if (!account) throw ApiError.notFound('Bank account not found');
  return account;
}

export async function addBankAccount(hospitalId, body) {
  const { kyb, bankAccounts } = await loadKyb(hospitalId);
  assertEditable(kyb);

  if (bankAccounts.length >= MAX_BANK_ACCOUNTS) {
    throw ApiError.badRequest(`You can add up to ${MAX_BANK_ACCOUNTS} bank accounts. Remove one to add another.`);
  }
  const { data, makePrimary } = readBankAccountBody(body);
  assertNotDuplicate(bankAccounts, data);

  // The first account is primary by definition.
  const isPrimary = makePrimary || bankAccounts.length === 0;
  await prisma.$transaction([
    ...(isPrimary ? [prisma.hospitalBankAccount.updateMany({ where: { hospitalId }, data: { isPrimary: false } })] : []),
    prisma.hospitalBankAccount.create({ data: { ...data, hospitalId, isPrimary } }),
  ]);
  await markStarted(hospitalId, kyb);
  return getKyb(hospitalId);
}

/** Replace an account's details. `isPrimary: true` makes it the primary account. */
export async function updateBankAccount(hospitalId, accountId, body) {
  const { kyb, bankAccounts } = await loadKyb(hospitalId);
  assertEditable(kyb);

  const account = await findOwnBankAccount(hospitalId, accountId);
  const { data, makePrimary } = readBankAccountBody(body);
  assertNotDuplicate(bankAccounts, data, account.id);

  if (body.isPrimary === false && account.isPrimary && bankAccounts.length > 1) {
    throw ApiError.badRequest('Make another account primary instead');
  }

  await prisma.$transaction([
    ...(makePrimary ? [prisma.hospitalBankAccount.updateMany({ where: { hospitalId }, data: { isPrimary: false } })] : []),
    prisma.hospitalBankAccount.update({
      where: { id: account.id },
      data: { ...data, isPrimary: makePrimary || account.isPrimary },
    }),
  ]);
  return getKyb(hospitalId);
}

/** Remove an account. If it was primary, the oldest remaining one takes over. */
export async function deleteBankAccount(hospitalId, accountId) {
  const { kyb } = await loadKyb(hospitalId);
  assertEditable(kyb);

  const account = await findOwnBankAccount(hospitalId, accountId);
  await prisma.$transaction(async (tx) => {
    await tx.hospitalBankAccount.delete({ where: { id: account.id } });
    if (account.isPrimary) {
      const next = await tx.hospitalBankAccount.findFirst({
        where: { hospitalId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      if (next) await tx.hospitalBankAccount.update({ where: { id: next.id }, data: { isPrimary: true } });
    }
  });
  return getKyb(hospitalId);
}
