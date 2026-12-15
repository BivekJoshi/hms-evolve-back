import { createLabTest, listLabTests, setLabTestActive, updateLabTest } from '../../services/hospital/labTest.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

const testId = (req) => Number(req.params.testId);

/** GET /lab/tests?search=&active=true&page= — with what each test measures and what is normal. */
export const getLabTests = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listLabTests(req.hospital.id, req.query)) });
});

export const addLabTest = asyncHandler(async (req, res) => {
  const test = await createLabTest(req.hospital.id, req.body || {});
  res.status(201).json({ success: true, message: `${test.name} added`, test });
});

export const editLabTest = asyncHandler(async (req, res) => {
  const test = await updateLabTest(req.hospital.id, testId(req), req.body || {});
  res.status(200).json({ success: true, message: `${test.name} saved. Reports already made stay the same.`, test });
});

export const switchLabTest = asyncHandler(async (req, res) => {
  const test = await setLabTestActive(req.hospital.id, testId(req), req.body || {});
  res.status(200).json({ success: true, message: `${test.name} is ${test.isActive ? 'offered again' : 'no longer offered'}`, test });
});
