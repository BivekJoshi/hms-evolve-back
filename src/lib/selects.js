/**
 * The fields of each model that are safe to send to the client.
 * Shared so every endpoint answers with the same shape, and never a password.
 */
export const publicHospitalSelect = {
  id: true,
  name: true,
  slug: true,
  phone: true,
  status: true,
  logoAt: true,
  activatedAt: true,
  createdAt: true,
};

export const publicUserSelect = {
  id: true,
  hospitalId: true,
  name: true,
  email: true,
  phone: true,
  role: true,
  isActive: true,
  lastLogin: true,
  twoStepOn: true,
  createdAt: true,
  updatedAt: true,
};

/** A user together with their hospital, as login and check-auth return it. `website` has the colours they work in. */
export const sessionUserSelect = {
  ...publicUserSelect,
  hospital: { select: { ...publicHospitalSelect, website: { select: { color: true, accent: true, themeMode: true } } } },
};

/** A KYB document's metadata. `storageKey` (where it sits on disk) stays server-side. */
export const publicDocumentSelect = {
  id: true,
  type: true,
  fileName: true,
  mimeType: true,
  sizeBytes: true,
  createdAt: true,
};

export const publicBankAccountSelect = {
  id: true,
  bankName: true,
  branch: true,
  accountName: true,
  accountNo: true,
  isPrimary: true,
  createdAt: true,
};

/**
 * A hospital's plan as its KYB shows it. Prices are Decimals here: send the row
 * through toPlan() (services/platform/plan.service.js) first.
 */
export const planSummarySelect = {
  id: true,
  code: true,
  name: true,
  priceMonthly: true,
  priceYearly: true,
  currency: true,
  isActive: true,
};

/** The plan fields of a hospital, for shapeKyb(). */
export const hospitalPlanSelect = {
  billingCycle: true,
  plan: { select: planSummarySelect },
};

/** A doctor, for toDoctor() (services/hospital/doctor.service.js). */
export const doctorSelect = {
  id: true,
  name: true,
  doctorProfile: {
    select: {
      specialty: true,
      qualification: true,
      registrationNo: true,
      room: true,
      slotMinutes: true,
      consultationFee: true,
      followUpDays: true,
      followUpFee: true,
      department: { select: { id: true, name: true } },
      hours: {
        select: { weekday: true, startMinute: true, endMinute: true },
        orderBy: [{ weekday: 'asc' }, { startMinute: 'asc' }],
      },
    },
  },
};

export const patientSelect = {
  id: true,
  patientNo: true,
  name: true,
  gender: true,
  phone: true,
  dateOfBirth: true,
  address: true,
  bloodGroup: true,
  oldNumber: true,
  diedAt: true,
  photoAt: true,
  isUnknown: true,
  createdAt: true,
};

/** With what only the front desk needs to know. */
export const patientDetailSelect = { ...patientSelect, email: true, nationalId: true };

/** An appointment with everything its ticket shows, for toAppointment() (services/hospital/appointment.service.js). */
export const appointmentSelect = {
  id: true,
  bookingCode: true,
  status: true,
  startsAt: true,
  endsAt: true,
  isWalkIn: true,
  reason: true,
  cancelReason: true,
  tokenNo: true,
  checkedInAt: true,
  calledAt: true,
  patient: { select: { id: true, patientNo: true, name: true, gender: true, phone: true, dateOfBirth: true, diedAt: true, photoAt: true } },
  doctor: { select: { id: true, name: true, doctorProfile: { select: { specialty: true, room: true, consultationFee: true, followUpDays: true, followUpFee: true } } } },
  department: { select: { id: true, name: true } },
  // What was paid for the visit itself: the doctor's fee may be another by now.
  paidBill: { select: { id: true, billNo: true, total: true, lines: { where: { kind: 'CONSULTATION' }, select: { unitPrice: true } } } },
  follows: { select: { id: true, startsAt: true } },
  // Only how far the visit is and when to come back, never what was written.
  consultation: { select: { finishedAt: true, followUpOn: true } },
  labOrders: { select: { status: true } },
  imagingOrders: { select: { status: true } },
  // To tell the patient what they will pay, tax included.
  hospital: { select: { taxRules: { where: { isActive: true }, select: { name: true, ratePercent: true, appliesTo: true } } } },
  emergencyVisit: { select: { id: true, fee: true } },
};

export const vitalsSelect = {
  id: true,
  systolic: true,
  diastolic: true,
  pulse: true,
  temperature: true,
  oxygen: true,
  respiration: true,
  pain: true,
  weight: true,
  height: true,
  createdAt: true,
  correctedAt: true,
  recordedBy: { select: { name: true } },
};

/**
 * Readings that count: not those put right since, nor those of a pregnancy check-up that
 * was crossed out. The check-up points to what was first written, so its corrections are
 * looked back from. A correction has the time of the first, so sort by `createdAt`.
 */
const ofCrossedOut = { pregnancyCheck: { cancelledAt: { not: null } } };
const CORRECTIONS = 5; // of the same readings, one after another
const lookingBack = Array.from({ length: CORRECTIONS + 1 }, (_, steps) => Array.from({ length: steps }).reduce((where) => ({ corrects: where }), ofCrossedOut));
export const readingsThatCount = { correction: null, NOT: { OR: lookingBack } };
export const latestReadingFirst = [{ createdAt: 'desc' }, { id: 'desc' }];

/** What the doctor wrote about a visit, for toConsultation() (services/hospital/consultation.service.js). */
export const consultationSelect = {
  id: true,
  kind: true,
  appointmentId: true,
  complaint: true,
  findings: true,
  diagnosis: true,
  advice: true,
  followUpOn: true,
  version: true,
  warnings: true,
  warningReason: true,
  finishedAt: true,
  doctor: { select: { id: true, name: true, doctorProfile: { select: { qualification: true, registrationNo: true } } } },
  medicines: {
    select: { medicineId: true, name: true, dose: true, frequency: true, duration: true, instructions: true, quantity: true },
    orderBy: { position: 'asc' },
  },
  notes: {
    select: { id: true, text: true, createdAt: true, writtenBy: { select: { name: true } } },
    orderBy: { id: 'asc' },
  },
};

/** A bill as its receipt shows it, for toBill() (services/hospital/bill.service.js). */
const doctorName = { select: { id: true, name: true } };

/** Who carried a service out, on a line of a bill or a charge, with every correction, the latest first. Read it with toWorkDoctor(). */
export const workDoctorSelect = {
  surgeryId: true,
  carriedOutBy: doctorName,
  doctorChanges: { select: { doctor: doctorName, reason: true, createdAt: true, createdBy: { select: { name: true } } }, orderBy: { id: 'desc' } },
};

export const billSelect = {
  id: true,
  billNo: true,
  appointmentId: true,
  subtotal: true,
  discount: true,
  discountReason: true,
  taxes: true,
  taxTotal: true,
  total: true,
  fromDeposit: true,
  method: true,
  reference: true,
  createdAt: true,
  customerName: true,
  admissionId: true,
  patient: { select: { id: true, patientNo: true, name: true, phone: true } },
  dispense: { select: { id: true } },
  labOrder: { select: { id: true, orderedBy: { select: { role: true } } } },
  imagingOrder: { select: { id: true, orderedBy: { select: { role: true } } } },
  packageSale: { select: { id: true, name: true, note: true } },
  createdBy: { select: { name: true } },
  lines: {
    select: { id: true, kind: true, description: true, quantity: true, unitPrice: true, amount: true, taxIncluded: true, ...workDoctorSelect },
    orderBy: { id: 'asc' },
  },
  refund: { select: { amount: true, toDeposit: true, method: true, reason: true, createdAt: true, createdBy: { select: { name: true } } } },
};

/** Primary first, then in the order they were added. */
export const bankAccountOrder = [{ isPrimary: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }];
