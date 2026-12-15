import { PaymentMethod } from '@prisma/client';
import { readChoice } from './readBody.js';

/** The ways money changes hands. DEPOSIT isn't one: that money is here already. */
const MONEY = Object.values(PaymentMethod).filter((method) => method !== 'DEPOSIT');

export const readMethod = (value) => readChoice(value, MONEY, 'Choose how it is paid');
