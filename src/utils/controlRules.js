/**
 * Whether a control measurement is fine, by the usual rules of laboratories
 * (Westgard). `value` is judged with the ones before it, newest first, all as
 * numbers of standard deviations from what it should be.
 *
 *   1-3s  one more than 3 SD off
 *   2-2s  two in a row more than 2 SD off, to the same side
 *   R-4s  two in a row, one more than 2 SD up and the other more than 2 SD down
 *   4-1s  four in a row more than 1 SD off, to the same side
 *   10x   ten in a row on the same side
 *   1-2s  one more than 2 SD off: a warning only
 */
export function judgeControl(value, before = []) {
  const runs = [value, ...before];
  const sameSide = (count, limit) => runs.length >= count && [1, -1].some((side) => runs.slice(0, count).every((z) => z * side > limit));
  const out = (rule) => ({ verdict: 'OUT', rule });

  if (Math.abs(value) > 3) return out('1-3s');
  if (sameSide(2, 2)) return out('2-2s');
  if (runs.length > 1 && Math.abs(value) > 2 && Math.abs(runs[1]) > 2) return out('R-4s'); // opposite sides: the same side is 2-2s
  if (sameSide(4, 1)) return out('4-1s');
  if (sameSide(10, 0)) return out('10x');
  return Math.abs(value) > 2 ? { verdict: 'WARNING', rule: '1-2s' } : { verdict: 'OK', rule: null };
}
