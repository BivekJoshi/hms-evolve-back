/**
 * What a bill comes to. Worked out in whole paisa, because fractions of a rupee
 * don't add up exactly in floating point. The frontend has the same sums in
 * helper/billMath.js to show the total first; the server's answer is the one
 * that counts, and a payment for any other total is refused.
 */

export const toPaisa = (rupees) => Math.round(Number(rupees) * 100);
export const toRupees = (paisa) => paisa / 100;

/**
 * `lines`: `[{ kind, quantity, unitPrice }]`, `rules`: the active tax rules,
 * `discount` in rupees. Tax is added on top of the price, after the discount,
 * which is shared between the consultation and the services by their size. Each
 * rule is worked out on the price, never on another tax.
 */
export function calculateBill(lines, rules, discount = 0) {
  const amount = (line) => toPaisa(line.unitPrice) * line.quantity;
  const sum = (items) => items.reduce((total, item) => total + item, 0);

  const subtotal = sum(lines.map(amount));
  const consultation = sum(lines.filter((line) => line.kind === 'CONSULTATION').map(amount));
  const off = toPaisa(discount);
  const offConsultation = subtotal ? Math.round((off * consultation) / subtotal) : 0;
  const taxable = {
    ALL: subtotal - off,
    CONSULTATION: consultation - offConsultation,
    SERVICE: subtotal - consultation - (off - offConsultation),
  };

  const taxes = rules
    .filter((rule) => taxable[rule.appliesTo] > 0 && Number(rule.ratePercent) > 0)
    .map((rule) => ({
      name: rule.name,
      ratePercent: Number(rule.ratePercent),
      // A rate has two decimals, so in hundredths of a percent it is whole.
      paisa: Math.round((taxable[rule.appliesTo] * Math.round(Number(rule.ratePercent) * 100)) / 10_000),
    }));
  const taxTotal = sum(taxes.map((tax) => tax.paisa));

  return {
    subtotal: toRupees(subtotal),
    discount: toRupees(off),
    taxes: taxes.map(({ paisa, ...tax }) => ({ ...tax, amount: toRupees(paisa) })),
    taxTotal: toRupees(taxTotal),
    total: toRupees(subtotal - off + taxTotal),
  };
}
