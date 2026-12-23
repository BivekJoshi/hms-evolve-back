/**
 * What a bill comes to. Worked out in whole paisa, because fractions of a rupee
 * don't add up exactly in floating point. The frontend has the same sums in
 * helper/billMath.js to show the total first; the server's answer is the one
 * that counts, and a payment for any other total is refused.
 */

export const toPaisa = (rupees) => Math.round(Number(rupees) * 100);
export const toRupees = (paisa) => paisa / 100;

/** `percent` (two decimals at most) of an amount, to the paisa. */
export const percentOf = (rupees, percent) => toRupees(Math.round((toPaisa(rupees) * Math.round(Number(percent) * 100)) / 10_000));

/** The order in which a discount is shared out between the kinds of line; what is never taxed comes after them. */
export const DISCOUNT_ORDER = ['CONSULTATION', 'SERVICE', 'MEDICINE', 'LAB', 'IMAGING', 'BED'];

/**
 * One line's part of its bill's discount, in paisa. `before` is what the lines before it come
 * to, in DISCOUNT_ORDER. Rounding the running total, not each part, makes the parts add up to
 * the discount, and those of one kind to what its tax was worked out on.
 */
export function discountPart({ amount, before, subtotal, discount }) {
  const upTo = (sum) => (subtotal ? Math.round((discount * sum) / subtotal) : 0);
  return upTo(before + amount) - upTo(before);
}

/**
 * `lines`: `[{ kind, quantity, unitPrice, taxIncluded }]`, `rules`: the active tax
 * rules, `discount` in rupees. Tax is added on top of the price, after the
 * discount, which is shared between the kinds of line by their size. A line with
 * `taxIncluded` (a price printed on the pack) is never taxed. Each rule is worked
 * out on the price, never on another tax.
 *
 * `medicineTotal` is the medicines' part of the total, which is as much as a
 * deposit for medicines may pay.
 */
export function calculateBill(lines, rules, discount = 0) {
  const amount = (line) => toPaisa(line.unitPrice) * line.quantity;
  const sum = (items) => items.reduce((total, item) => total + item, 0);

  const subtotal = sum(lines.map(amount));
  const off = toPaisa(discount);

  const taxable = { ALL: 0 };
  let before = 0;
  for (const kind of DISCOUNT_ORDER) {
    const size = sum(lines.filter((line) => line.kind === kind && !line.taxIncluded).map(amount));
    taxable[kind] = size - discountPart({ amount: size, before, subtotal, discount: off });
    taxable.ALL += taxable[kind];
    before += size;
  }

  // A rate has two decimals, so in hundredths of a percent it is whole.
  const taxOn = (paisa, rule) => Math.round((paisa * Math.round(Number(rule.ratePercent) * 100)) / 10_000);
  const taxes = rules
    .filter((rule) => taxable[rule.appliesTo] > 0 && Number(rule.ratePercent) > 0)
    .map((rule) => ({
      name: rule.name,
      ratePercent: Number(rule.ratePercent),
      paisa: taxOn(taxable[rule.appliesTo], rule),
    }));
  const taxTotal = sum(taxes.map((tax) => tax.paisa));
  const total = subtotal - off + taxTotal;

  const medicines = sum(lines.filter((line) => line.kind === 'MEDICINE').map(amount));
  const medicineTaxes = rules.filter((rule) => ['ALL', 'MEDICINE'].includes(rule.appliesTo)).map((rule) => taxOn(taxable.MEDICINE, rule));
  const medicineTotal = medicines - (subtotal ? Math.round((off * medicines) / subtotal) : 0) + sum(medicineTaxes);

  return {
    subtotal: toRupees(subtotal),
    discount: toRupees(off),
    taxes: taxes.map(({ paisa, ...tax }) => ({ ...tax, amount: toRupees(paisa) })),
    taxTotal: toRupees(taxTotal),
    total: toRupees(total),
    medicineTotal: toRupees(Math.min(medicineTotal, total)),
  };
}
