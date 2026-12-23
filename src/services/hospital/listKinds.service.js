import { LISTS } from '../../config/listColumns.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { toPaisa, toRupees } from '../../utils/billMath.js';
import { inPortions } from '../../utils/inPortions.js';
import { fromDateColumn, localDay } from '../../utils/localTime.js';
import { STUDY_FIELDS } from './imagingStudy.service.js';
import { MAX_PARTS, readPart, TEST_FIELDS } from './labTest.service.js';
import { MEDICINE_FIELDS, NEW_MEDICINE } from './medicine.service.js';
import { findRegistered, lockRegistration, PATIENT_FIELDS, writePatients } from './patient.service.js';
import { SERVICE_FIELDS } from './priceList.service.js';
import { lineCost, readUnitCost } from './purchase.service.js';
import { addNewBatches, STOCK_FIELDS } from './stock.service.js';
import { ITEM_FIELDS, lockItemsByName, PUT_IN_FIELDS, putInMany } from './store.service.js';
import { SUPPLIER_FIELDS } from './supplier.service.js';

/**
 * What is special about each list that comes from a file (listImport.service.js has what
 * they share). A line is checked by the readers of the app's own forms. Of each list:
 *
 * `read(line, answers)`       checks one line: `line.body` → `line.data`, or `line.wrong(column, message)`
 * `sameThing(body)`           what tells the thing of a line, where several lines may be about one;
 *                             `inherits` are the columns that may stand on its first line only
 * `load(db, hospitalId, …)`   once, what the hospital has already that the lines are compared with
 * `place(lines, known)`       which of the right lines are new, and which are there already
 * `write(tx, user, lines)`    saves the new ones, and `makes(lines)` counts what they are
 * `rows(hospitalId)`          the list as it is now, for the file taken out
 */

const REASON = 'Brought in from a file';
/** A name as it is compared. The cells of a file have single spaces; what was typed by hand may have two. */
const low = (text) => text.toLowerCase().replace(/\s+/g, ' ');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const countOf = (count, one, many) => ({ count, label: count === 1 ? one : many });

/** Run each field's reader; whoever refuses, its column is wrong. */
function readInto(line, fields, body = line.body) {
  const data = {};
  for (const [key, read] of Object.entries(fields)) {
    if (line.isWrong(key)) continue;
    try {
      data[key] = read(body);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      line.wrong(key, error.message);
    }
  }
  return data;
}

/** The fields nobody filled are as `standard` says. */
const withStandard = (body, standard) => ({ ...body, ...Object.fromEntries(Object.entries(standard).filter(([key]) => (body[key] ?? '') === '')) });

const isTurnedOff = (thing) => (thing.isActive ? '' : ', turned off');

// -----------------------------------------------------------------------------
// Lists of names: prices, examinations, suppliers
// -----------------------------------------------------------------------------

function namedList(model, fields, { one, many, order = [{ name: 'asc' }, { id: 'asc' }] }) {
  return {
    read(line) {
      line.data = readInto(line, fields);
    },
    async load(db, hospitalId) {
      const rows = await db[model].findMany({ where: { hospitalId }, select: { name: true, isActive: true } });
      return new Map(rows.map((row) => [low(row.name), row]));
    },
    place(lines, known) {
      const first = new Map();
      for (const line of lines) {
        const key = low(line.data.name);
        const earlier = first.get(key);
        if (known.has(key)) line.there(`On the list already${isTurnedOff(known.get(key))}`);
        else if (!earlier) first.set(key, line);
        else if (same({ ...earlier.data, name: key }, { ...line.data, name: key })) line.there(`The same as line ${earlier.line}`);
        else line.wrong('name', `This name is on line ${earlier.line} as well, with other details. Keep one of the two.`);
      }
    },
    async write(tx, user, lines) {
      await inPortions(lines.map(({ data }) => ({ ...data, hospitalId: user.hospitalId })), (data) => tx[model].createMany({ data }));
    },
    makes: (lines) => [countOf(lines.length, one, many)],
    count: (hospitalId) => prisma[model].count({ where: { hospitalId, isActive: true } }),
    async rows(hospitalId) {
      const rows = await prisma[model].findMany({ where: { hospitalId, isActive: true }, orderBy: order });
      return rows.map((row) => ({ ...row, ...(row.price !== undefined && { price: Number(row.price) }) }));
    },
  };
}

// -----------------------------------------------------------------------------
// Things with batches on a shelf: medicines, the general store
// -----------------------------------------------------------------------------

const MOST_WORTH = 99_999_999_999; // rupees of one batch: the database has room for twelve digits
const batchKey = ({ batchNo, expiresOn }) => `${low(batchNo ?? '')}|${expiresOn ?? ''}`;

/** What one cost, so that all of them together come to what the batch is worth. */
function costOfOne({ quantity, value, unitCost }) {
  const worth = Number(value);
  if (unitCost !== undefined && unitCost !== null && lineCost({ quantity, unitCost: Number(unitCost) }) === toPaisa(worth)) return Number(unitCost);
  if (!worth) return null;
  return Math.round((worth / quantity) * 10_000) / 10_000;
}

/**
 * Each line is a thing, one of its batches, or both. Several lines with one thing are
 * several batches; its details may stand on the first of them only.
 */
function stockedList(key, { fields, stockFields, keyFields, standard, model, batches, stockWhere, one, many, prepare, create, addBatches }) {
  const { columns } = LISTS[key];
  const ofStock = columns.filter((column) => column.ofStock);
  const thingKey = (data) => keyFields.map((field) => low(data[field] ?? '')).join('|');
  return {
    sameThing: (body) => (body.name ? thingKey(body) : null),
    inherits: columns.filter((column) => !column.ofStock && !keyFields.includes(column.key)).map((column) => column.key),
    read(line) {
      const { body } = line;
      line.data = readInto(line, fields, withStandard(body, standard));
      line.stock = null;
      const isFilled = ofStock.some((column) => (body[column.key] ?? '') !== '' || line.isWrong(column.key));
      if (!isFilled || body.quantity === 0) return;
      for (const column of ofStock) if (column.needed && (body[column.key] ?? '') === '' && !line.isWrong(column.key)) line.wrong(column.key, `${column.label} is missing. A batch needs it.`);
      line.stock = readInto(line, { ...stockFields, unitCost: ({ unitCost }) => ((unitCost ?? '') === '' ? null : readUnitCost({ unitCost })) }, body);
      if (!line.problems.length && lineCost({ quantity: line.stock.quantity, unitCost: line.stock.unitCost ?? 0 }) > toPaisa(MOST_WORTH)) line.wrong('unitCost', 'Quantity and cost come to too large an amount');
    },
    async load(db, hospitalId, lines, isSaving) {
      if (isSaving) await prepare?.(db, hospitalId, lines);
      const things = await db[model].findMany({ where: { hospitalId }, select: { id: true, isActive: true, ...Object.fromEntries(keyFields.map((field) => [field, true])) } });
      const known = new Map(things.map((thing) => [thingKey(thing), { ...thing, batches: new Set() }]));
      const ofThing = new Map([...known.values()].map((thing) => [thing.id, thing]));
      const wanted = [...new Set(lines.map((line) => known.get(thingKey(line.data))?.id).filter(Boolean))];
      for (const batch of await db[batches.model].findMany({ where: { [batches.of]: { in: wanted } }, select: { [batches.of]: true, batchNo: true, expiresOn: true } })) {
        ofThing.get(batch[batches.of])?.batches.add(batchKey({ batchNo: batch.batchNo, expiresOn: fromDateColumn(batch.expiresOn) }));
      }
      return known;
    },
    place(lines, known) {
      const first = new Map();
      for (const line of lines) {
        const thing = thingKey(line.data);
        const there = known.get(thing);
        const batch = line.stock && batchKey(line.stock);
        const earlier = first.get(thing);
        if (there) {
          line.thingId = there.id;
          if (!batch) line.there(`On the list already${isTurnedOff(there)}`);
          else if (there.batches.has(batch)) line.there('This batch is in the stock already');
          else if (!there.isActive) line.wrong('name', 'This is on the list, but turned off. Turn it on first.');
          if (!batch || line.isThere || line.problems.length) continue;
        } else if (earlier) {
          const other = columns.find((column) => !column.ofStock && !keyFields.includes(column.key) && line.values[column.key] && !same(earlier.data[column.key], line.data[column.key]));
          if (other) {
            line.wrong(other.key, `${other.label} is not the same as on line ${earlier.line}, which is about the same thing`);
            continue;
          }
          if (!batch) {
            line.there(`The same as line ${earlier.line}`);
            continue;
          }
        }
        const batches = earlier?.batches ?? new Map();
        if (batch && batches.has(batch)) {
          line.wrong('batchNo', `This batch is on line ${batches.get(batch)} as well. Write it once, with the whole quantity.`);
          continue;
        }
        if (batch) batches.set(batch, line.line);
        line.isFirst = !there && !earlier;
        if (!earlier) first.set(thing, { line: line.line, data: line.data, batches });
      }
    },
    async write(tx, user, lines) {
      const ids = new Map();
      await inPortions(lines.filter((line) => line.isFirst), async (portion) => {
        const made = await tx[model].createManyAndReturn({ data: portion.map(({ data }) => ({ ...data, ...create?.(user), hospitalId: user.hospitalId })), select: { id: true, ...Object.fromEntries(keyFields.map((field) => [field, true])) } });
        for (const thing of made) ids.set(thingKey(thing), thing.id);
      });
      // In the order of their ids, as everybody locks them.
      const stock = lines.filter((line) => line.stock).map((line) => ({ ...line.stock, id: line.thingId ?? ids.get(thingKey(line.data)) })).sort((a, b) => a.id - b.id);
      if (stock.length) await addBatches(tx, user, stock.map(({ id, ...batch }) => ({ ...batch, [batches.of]: id })), REASON);
    },
    makes(lines) {
      const stock = lines.filter((line) => line.stock);
      const worth = stock.reduce((sum, { stock: { quantity, unitCost } }) => sum + lineCost({ quantity, unitCost: unitCost ?? 0 }), 0);
      return [countOf(lines.filter((line) => line.isFirst).length, one, many), ...(stock.length ? [{ ...countOf(stock.length, 'batch of stock', 'batches of stock'), worth: toRupees(worth) }] : [])];
    },
    count: (hospitalId) => prisma[model].count({ where: { hospitalId, isActive: true } }),
    async rows(hospitalId) {
      const things = await prisma[model].findMany({
        where: { hospitalId, isActive: true },
        include: { batches: { where: stockWhere, select: { batchNo: true, expiresOn: true, quantity: true, value: true, ...(model === 'medicine' && { unitCost: true }) }, orderBy: { id: 'asc' } } },
        orderBy: [...keyFields.map((field) => ({ [field]: 'asc' })), { id: 'asc' }],
      });
      return things.flatMap(({ batches: onShelf, ...thing }) => {
        const own = { ...thing, ...(thing.price !== undefined && { price: Number(thing.price) }) };
        return onShelf.length ? onShelf.map((batch) => ({ ...own, batchNo: batch.batchNo, expiresOn: batch.expiresOn, quantity: batch.quantity, unitCost: costOfOne(batch) })) : [own];
      });
    },
  };
}

// -----------------------------------------------------------------------------
// Laboratory tests: a line for each part
// -----------------------------------------------------------------------------

const LIMITS = ['menLow', 'menHigh', 'womenLow', 'womenHigh', 'childLow', 'childHigh', 'criticalLow', 'criticalHigh'];
const WORDS = ['normalText', 'criticalText'];
/** readPart() stops at the first thing it refuses. Asked for a few columns at a time, it tells which ones are wrong. */
const PART_COLUMNS = [['unit'], ['menLow', 'menHigh'], ['womenLow', 'womenHigh'], ['childLow', 'childHigh'], ['criticalLow', 'criticalHigh'], ['normalText'], ['criticalText']];
const pick = (body, keys) => Object.fromEntries(keys.map((key) => [key, body[key]]));

const labTests = {
  sameThing: (body) => (body.name ? low(body.name) : null),
  inherits: ['sample', 'price'],
  read(line) {
    const { body } = line;
    const has = (key) => (body[key] ?? '') !== '';
    const hasLimits = LIMITS.some(has);
    const hasWords = WORDS.some(has);
    line.data = readInto(line, TEST_FIELDS);
    const isText = has('isText') ? body.isText : hasWords && !hasLimits;
    if (isText && hasLimits) line.wrong(LIMITS.find(has), 'A part that is answered in words has no limits');
    if (!isText && hasWords) line.wrong(WORDS.find(has), 'Only a part that is answered in words has a usual or a critical answer. Write Yes under “Answered in words”.');
    const readSome = (column, some) => {
      try {
        return readPart({ isText, ...some }, 0);
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        return line.isWrong(column) ? null : line.wrong(column, error.message);
      }
    };
    if (!line.isWrong('partName')) readSome('partName', { name: body.partName });
    const name = line.isWrong('partName') ? 'this part' : body.partName;
    for (const keys of PART_COLUMNS) if (!keys.some(line.isWrong)) readSome(keys.find(has) ?? keys[0], { name, ...pick(body, keys) });
    if (!line.problems.length) line.part = readPart({ ...pick(body, ['unit', ...LIMITS, ...WORDS]), isText, name }, 0);
  },
  async load(db, hospitalId) {
    const rows = await db.labTest.findMany({ where: { hospitalId }, select: { name: true, isActive: true } });
    return new Map(rows.map((row) => [low(row.name), row]));
  },
  /** Also about the wrong lines: a test without one of its parts would not be the test somebody wrote. */
  placeAll(lines, known) {
    const tests = new Map();
    let above = null;
    for (const line of lines) {
      // Under merged cells the name, sample and price are empty: this is a part of the test above, and wrong together with it.
      const isUnderMerged = ['name', 'sample', 'price'].every((column) => !line.values[column]);
      const key = line.body.name ? low(line.body.name) : isUnderMerged ? above : null;
      above = key;
      if (key) tests.set(key, [...(tests.get(key) ?? []), line]);
    }
    for (const [key, parts] of tests) {
      const there = known.get(key);
      if (there) {
        for (const line of parts) if (!line.problems.length) line.there(`This test is on the list already${isTurnedOff(there)}`);
        continue;
      }
      const seen = new Map();
      const [first] = parts;
      for (const line of parts) {
        if (line.problems.length) continue;
        const partKey = low(line.part.name);
        const other = ['sample', 'price'].find((field) => first.data[field] !== undefined && line.data[field] !== first.data[field]);
        if (other) line.wrong(other, `This is not the same as on line ${first.line}, which is about the same test`);
        else if (seen.has(partKey)) line.wrong('partName', `This part is on line ${seen.get(partKey)} as well`);
        else seen.set(partKey, line.line);
      }
      if (parts.length > MAX_PARTS) for (const line of parts) line.wrong('name', `A test can have at most ${MAX_PARTS} parts, and this one has ${parts.length}`);
      const bad = parts.find((line) => line.problems.length);
      if (bad) for (const line of parts) if (!line.problems.length) line.wrong('name', `Left out together with line ${bad.line}, which is wrong: a test comes in with all its parts`);
    }
  },
  async write(tx, { hospitalId }, lines) {
    const tests = new Map();
    for (const line of lines) {
      const key = low(line.data.name);
      if (!tests.has(key)) tests.set(key, { data: line.data, parts: [] });
      tests.get(key).parts.push(line.part);
    }
    const parts = [];
    await inPortions([...tests.values()], async (portion) => {
      for (const { id, name } of await tx.labTest.createManyAndReturn({ data: portion.map(({ data }) => ({ ...data, hospitalId })), select: { id: true, name: true } })) {
        parts.push(...tests.get(low(name)).parts.map((part, i) => ({ ...part, testId: id, position: i + 1 })));
      }
    });
    await inPortions(parts, (data) => tx.labTestPart.createMany({ data }));
  },
  makes: (lines) => [countOf(new Set(lines.map((line) => low(line.data.name))).size, 'test', 'tests'), countOf(lines.length, 'part', 'parts')],
  count: (hospitalId) => prisma.labTest.count({ where: { hospitalId, isActive: true } }),
  async rows(hospitalId) {
    const tests = await prisma.labTest.findMany({ where: { hospitalId, isActive: true }, include: { parts: { orderBy: { position: 'asc' } } }, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
    return tests.flatMap(({ name, sample, price, parts }) =>
      parts.map(({ name: partName, ...part }) => ({
        ...part, ...Object.fromEntries(LIMITS.map((key) => [key, part[key] === null ? null : Number(part[key])])),
        name, sample, price: Number(price), partName,
      })),
    );
  },
};

// -----------------------------------------------------------------------------
// Patients
// -----------------------------------------------------------------------------

const patients = {
  read(line, { age }) {
    const { body } = line;
    const { dateOfBirth, nepaliBirthday } = body;
    if (dateOfBirth && dateOfBirth > localDay()) line.wrong('dateOfBirth', `${dateOfBirth} is still to come. If it is a Nepali date, name the column “Date of birth (BS)”.`);
    else if (dateOfBirth && nepaliBirthday && dateOfBirth !== nepaliBirthday) line.wrong('nepaliBirthday', `The two dates of birth are not the same day: this one is ${nepaliBirthday} in the English calendar`);
    const birthday = dateOfBirth || nepaliBirthday || '';
    // A date that can't be read is wrong already: an age doesn't stand in for it.
    const isRough = !birthday && age === 'YES' && !line.isWrong('dateOfBirth') && !line.isWrong('nepaliBirthday') && Boolean(body.age);
    line.isRoughBirthday = isRough;
    line.data = readInto(line, PATIENT_FIELDS, { ...body, dateOfBirth: isRough ? body.age : birthday });
  },
  async load(db, hospitalId, lines, isSaving) {
    if (isSaving) await lockRegistration(db, hospitalId);
    return findRegistered(db, hospitalId, lines.map((line) => line.data));
  },
  place(lines, known) {
    for (const line of lines) {
      const person = { ...line.data, isRoughBirthday: line.isRoughBirthday, line: line.line };
      const found = known.find(person);
      if (!found) known.add(person);
      else if (found.patient.line) line.there(`The same person as on line ${found.patient.line}: same ${found.how}`);
      else line.there(`Registered already as patient ${found.patient.patientNo}: same ${found.how}`);
    }
  },
  write: (tx, user, lines) => writePatients(tx, user.hospitalId, lines.map((line) => line.data)),
  makes: (lines) => [countOf(lines.length, 'patient', 'patients')],
  count: (hospitalId) => prisma.patient.count({ where: { hospitalId, joinedToId: null, isUnknown: false } }),
  /** In portions, by number: a hospital may have very many. */
  async rows(hospitalId) {
    const rows = [];
    for (let after = 0; ;) {
      const portion = await prisma.patient.findMany({
        where: { hospitalId, joinedToId: null, isUnknown: false, patientNo: { gt: after } },
        select: { patientNo: true, ...Object.fromEntries(Object.keys(PATIENT_FIELDS).map((field) => [field, true])) },
        orderBy: { patientNo: 'asc' },
        take: 5000,
      });
      if (!portion.length) return rows;
      rows.push(...portion);
      after = portion.at(-1).patientNo;
    }
  },
};

// -----------------------------------------------------------------------------

const withoutActive = (values) => Object.fromEntries(Object.entries(values).filter(([key]) => key !== 'isActive'));

export const LIST_KINDS = {
  patients,
  medicines: stockedList('medicines', {
    fields: withoutActive(MEDICINE_FIELDS), stockFields: STOCK_FIELDS, keyFields: ['name', 'strength', 'form'], standard: withoutActive(NEW_MEDICINE),
    model: 'medicine', batches: { model: 'stockBatch', of: 'medicineId' }, stockWhere: { quantity: { gt: 0 } },
    one: 'medicine', many: 'medicines', addBatches: addNewBatches,
  }),
  services: namedList('service', SERVICE_FIELDS, { one: 'price', many: 'prices' }),
  'lab-tests': labTests,
  'imaging-studies': namedList('imagingStudy', STUDY_FIELDS, { one: 'examination', many: 'examinations' }),
  suppliers: namedList('supplier', SUPPLIER_FIELDS, { one: 'supplier', many: 'suppliers' }),
  'store-items': stockedList('store-items', {
    fields: ITEM_FIELDS, stockFields: PUT_IN_FIELDS, keyFields: ['name'], standard: {},
    model: 'storeItem', batches: { model: 'storeBatch', of: 'itemId' }, stockWhere: { quantity: { gt: 0 } },
    one: 'thing', many: 'things', addBatches: putInMany, create: (user) => ({ createdById: user.id }),
    // By hand the item is locked before its batches: here too, or the same batch could be made twice.
    prepare: (tx, hospitalId, lines) => lockItemsByName(tx, hospitalId, lines.map((line) => line.data.name)),
  }),
};
