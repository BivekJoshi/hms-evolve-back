import bcryptjs from 'bcryptjs';

import {
  findSessionUser,
  findUserByEmail,
  toSession,
  updateLoginState,
} from '../../services/auth/user.service.js';
import { registerHospital } from '../../services/hospital/hospital.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiError } from '../../utils/ApiError.js';
import { assertPasswordRules } from '../../utils/passwordRules.js';
import { clearAuthCookie, generateTokenAndSetCookie } from '../../utils/token.js';

const SALT_ROUNDS = 10;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Compared against when the email is not registered, so a wrong email takes as
// long as a wrong password and response timing doesn't reveal who has an account.
const DUMMY_HASH = bcryptjs.hashSync('hms-evolve-timing-placeholder', SALT_ROUNDS);

const asText = (value) => (typeof value === 'string' ? value.trim() : '');

/**
 * POST /api/auth/signup
 * Registers a hospital and its first admin, and signs the admin in. The hospital
 * starts PENDING_KYB: the next step is verification. Staff accounts are not
 * self-service; a hospital admin will add them.
 */
export const signup = asyncHandler(async (req, res) => {
  const { hospitalName, hospitalPhone, name, email, password } = req.body || {};

  const cleanHospitalName = asText(hospitalName);
  const cleanHospitalPhone = asText(hospitalPhone);
  const cleanName = asText(name);
  const cleanEmail = asText(email);

  if (!cleanHospitalName) throw ApiError.badRequest('Enter the hospital name');
  if (cleanHospitalName.length > 255) throw ApiError.badRequest('Hospital name must be 255 characters or fewer');
  if (cleanHospitalPhone.length > 50) throw ApiError.badRequest('Phone number must be 50 characters or fewer');
  if (!cleanName) throw ApiError.badRequest('Enter your full name');
  if (cleanName.length > 255) throw ApiError.badRequest('Name must be 255 characters or fewer');
  if (!EMAIL_PATTERN.test(cleanEmail)) throw ApiError.badRequest('Enter a valid email address');
  assertPasswordRules(password);

  if (await findUserByEmail(cleanEmail)) {
    throw ApiError.conflict('An account with this email already exists');
  }

  const sessionUser = await registerHospital({
    hospitalName: cleanHospitalName,
    hospitalPhone: cleanHospitalPhone || null,
    adminName: cleanName,
    email: cleanEmail,
    hashedPassword: await bcryptjs.hash(password, SALT_ROUNDS),
  });

  generateTokenAndSetCookie(res, sessionUser.id);
  res.status(201).json({
    success: true,
    message: `${cleanHospitalName} is registered. Complete verification to start using HMS Evolve.`,
    ...toSession(sessionUser),
    nextStep: 'KYB',
  });
});

/** POST /api/auth/login */
export const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body || {};
  if (!asText(email) || typeof password !== 'string' || !password) {
    throw ApiError.badRequest('Email and password are required');
  }

  const user = await findUserByEmail(email);
  const passwordMatches = await bcryptjs.compare(password, user?.password || DUMMY_HASH);

  if (!user || !passwordMatches) throw ApiError.unauthorized('Invalid email or password');
  if (!user.isActive) throw ApiError.forbidden('This account has been deactivated');

  const sessionUser = await updateLoginState(user.id);
  generateTokenAndSetCookie(res, user.id);

  res.status(200).json({ success: true, message: 'Logged in successfully', ...toSession(sessionUser) });
});

/** POST /api/auth/logout */
export const logout = asyncHandler(async (req, res) => {
  clearAuthCookie(res);
  res.status(200).json({ success: true, message: 'Logged out successfully' });
});

/** GET /api/auth/check-auth — the signed-in user and their hospital. */
export const checkAuth = asyncHandler(async (req, res) => {
  const sessionUser = await findSessionUser(req.userId);
  if (!sessionUser) throw ApiError.unauthorized('User not found');
  res.status(200).json({ success: true, ...toSession(sessionUser) });
});
