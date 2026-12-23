import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_BS_YEAR, MIN_BS_YEAR, adToBs, bsMonthDays, bsToAd } from '../src/utils/nepaliDate.js';
import { moveDay } from '../src/utils/payMath.js';

/*
  The table itself is checked when it is loaded, against the known Baishakh 1 dates: a wrong
  month length throws before any of this runs. These check what that cannot: that every day of
  the table goes there and back, that the published dates the sources disagreed on come out
  right, and that the edges refuse rather than guess.
*/

test('every day of the table goes to the other calendar and back', () => {
  const end = bsToAd(MAX_BS_YEAR, 12, bsMonthDays(MAX_BS_YEAR, 12));
  let day = bsToAd(MIN_BS_YEAR, 1, 1);
  let previous = null;
  let count = 0;
  while (day <= end) {
    const bs = adToBs(day);
    assert.equal(bsToAd(bs.year, bs.month, bs.day), day);
    // The day after an English day is the day after its Nepali one: none left out, none twice.
    if (previous) {
      const isNext = bs.year === previous.year && bs.month === previous.month && bs.day === previous.day + 1;
      const wasLast = previous.day === bsMonthDays(previous.year, previous.month);
      const isNewMonth = bs.day === 1 && bs.year * 12 + bs.month === previous.year * 12 + previous.month + 1;
      assert.ok(wasLast ? isNewMonth : isNext, `${day} follows the day before it`);
    }
    previous = bs;
    day = moveDay(day, 1);
    count += 1;
  }
  assert.ok(count > 33_000, `${count} days`);
});

test('it starts where the almanac starts', () => {
  assert.equal(bsToAd(2000, 1, 1), '1943-04-14');
  assert.deepEqual(adToBs('2026-04-14'), { year: 2083, month: 1, day: 1 });
});

test('it refuses what is outside the table, and days a month does not have', () => {
  assert.throws(() => adToBs('1900-01-01'), RangeError);
  assert.throws(() => adToBs('1943-04-13'), RangeError);
  assert.throws(() => adToBs('2034-04-14'), RangeError); // the table's last day is the one before
  assert.throws(() => adToBs('no date'), RangeError);
  assert.throws(() => bsToAd(MAX_BS_YEAR + 1, 1, 1), RangeError);
  assert.throws(() => bsToAd(MIN_BS_YEAR - 1, 1, 1), RangeError);
  assert.throws(() => bsToAd(2083, 1, 32), RangeError); // Baishakh 2083 has 31
  assert.throws(() => bsToAd(2083, 1, 0), RangeError);
  assert.throws(() => bsToAd(2083, 13, 1), RangeError);
  assert.throws(() => bsToAd(2083, 0, 1), RangeError);
});

/* Every boundary the source tables disagreed on, as published. Four calendar sites
   (hamropatro, Ramro Patro, ashesh, nepcal) agree on each; the ones with a dated
   notice behind them say so. If one of these fails, the table changed — find out why
   before changing the test. */
const PUBLISHED = [
  ['2047-08-01', '1990-11-17'],
  ['2049-09-01', '1992-12-16'],
  ['2050-11-01', '1994-02-13'],
  ['2053-09-01', '1996-12-16'],
  ['2054-11-01', '1998-02-13'],
  ['2055-04-01', '1998-07-17'],
  ['2058-03-01', '2001-06-15'],
  ['2070-04-01', '2013-07-16'],
  ['2070-08-01', '2013-11-16'],
  ['2072-09-01', '2015-12-16'],
  ['2074-04-01', '2017-07-16'],
  ['2075-05-01', '2018-08-17'],
  ['2075-06-01', '2018-09-17'],
  ['2079-07-01', '2022-10-18'],
  ['2079-08-01', '2022-11-17'], // the 2022 election, "November 20 (Mangsir 4)"
  ['2079-10-01', '2023-01-15'],
  ['2079-11-01', '2023-02-13'],
  ['2079-12-01', '2023-03-15'],
  ['2080-03-01', '2023-06-16'],
  ['2080-04-01', '2023-07-17'],
  ['2080-07-01', '2023-10-18'],
  ['2080-10-01', '2024-01-15'], // exchange notice: "public holiday for Monday (today) i.e. on the 1st Magh"
  ['2080-12-01', '2024-03-14'],
  ['2081-03-01', '2024-06-15'],
  ['2081-12-01', '2025-03-14'],
  ['2082-02-01', '2025-05-15'],
  ['2082-04-01', '2025-07-17'], // "आज साउन १ गतेदेखि नयाँ आर्थिक वर्ष २०८२/८३ सुरु"
  ['2082-07-01', '2025-10-18'],
  ['2082-10-01', '2026-01-15'], // exchange notice: "Thursday (today) i.e. on 1st Magh"
  ['2083-07-01', '2026-10-18'], // the committee's notice: "Wednesday, Kartik 4, 2083"
  ['2083-08-01', '2026-11-17'],
  ['2083-10-01', '2027-01-15'],
];

test('it is the published calendar', () => {
  for (const [bs, ad] of PUBLISHED) {
    const [year, month, day] = bs.split('-').map(Number);
    assert.equal(bsToAd(year, month, day), ad, `${bs} BS`);
    assert.deepEqual(adToBs(ad), { year, month, day });
  }
  assert.deepEqual(adToBs('2026-10-30'), { year: 2083, month: 7, day: 13 }); // hamropatro's "today" when this was checked
});

test('it has the days everybody in Nepal remembers', () => {
  assert.deepEqual(adToBs('1951-02-18'), { year: 2007, month: 11, day: 7 }); // the first Democracy Day
  assert.deepEqual(adToBs('2006-04-24'), { year: 2063, month: 1, day: 11 }); // parliament restored
  assert.deepEqual(adToBs('2008-05-28'), { year: 2065, month: 2, day: 15 }); // the republic
  assert.deepEqual(adToBs('2015-04-25'), { year: 2072, month: 1, day: 12 }); // the great earthquake
  assert.deepEqual(adToBs('2015-09-20'), { year: 2072, month: 6, day: 3 }); // the constitution
});
