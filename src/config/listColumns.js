/**
 * The lists a hospital can bring in from a file and take out as one, and the columns of
 * each. The reader, the empty file and the file taken out all follow these. `label` is the
 * heading as we write it, `names` are others it is known by; capitals, spaces, dots and
 * what stands in brackets don't matter (utils/csvFile.js). `type` is a reader of
 * utils/sheetCell.js. `key` is the field in the app's own form.
 */

export const MAX_LINES = 5000;

/** The last column of the file with the lines that were left out. It is not read. */
export const WHY = 'Why it was left out';

const YES_NO = { type: 'flag' };

/** Batches of what is on the shelf. A column that is `ofStock` says nothing about the thing itself. */
const stockColumns = (needs) => [
  { key: 'batchNo', label: 'Batch number', type: 'code', ofStock: true, needed: needs, names: ['Batch', 'Batch no', 'Lot', 'Lot no', 'Lot number', 'ब्याच', 'ब्याच नं'] },
  { key: 'expiresOn', label: 'Expiry date', type: 'day', monthIsEnough: true, ofStock: true, needed: needs, names: ['Expiry', 'Expires', 'Expires on', 'Exp', 'Exp date', 'Expiration', 'Expiration date', 'म्याद', 'म्याद सकिने मिति'] },
  { key: 'quantity', label: 'Quantity', type: 'number', ofStock: true, needed: true, names: ['Qty', 'Stock', 'In stock', 'How many', 'Balance', 'Closing stock', 'परिमाण', 'मौज्दात'] },
  { key: 'unitCost', label: 'Cost of one', type: 'number', ofStock: true, names: ['Cost', 'Unit cost', 'Cost price', 'Purchase price', 'Purchase rate', 'Buying price', 'CP', 'खरिद मूल्य'] },
];

const PRICE = { key: 'price', label: 'Price', type: 'number', required: true, names: ['Rate', 'Charge', 'Fee', 'Selling price', 'Sale price', 'Sales rate', 'MRP', 'Price for one', 'मूल्य', 'दर', 'शुल्क'] };

export const LISTS = {
  patients: {
    kind: 'PATIENTS',
    title: 'Patients',
    columns: [
      { key: 'name', label: 'Name', required: true, names: ['Full name', 'Patient', 'Patient name', 'Name of patient', 'नाम', 'पूरा नाम', 'बिरामीको नाम'] },
      { key: 'gender', label: 'Gender', type: 'choice', required: true, names: ['Sex', 'M/F', 'लिङ्ग', 'लिंग'], choices: { MALE: ['Male', 'M', 'Man', 'Boy', 'पुरुष', 'पुरूष', 'पु'], FEMALE: ['Female', 'F', 'Woman', 'Girl', 'महिला', 'स्त्री', 'म'], OTHER: ['Other', 'O', 'Others', 'Third gender', 'अन्य', 'तेस्रो लिङ्गी'] } },
      { key: 'phone', label: 'Phone', type: 'phone', names: ['Phone no', 'Phone number', 'Mobile', 'Mobile no', 'Mobile number', 'Contact', 'Contact no', 'Contact number', 'Telephone', 'Cell', 'फोन', 'फोन नं', 'फोन नम्बर', 'मोबाइल', 'मोबाइल नं', 'सम्पर्क नं'] },
      { key: 'dateOfBirth', label: 'Date of birth', type: 'day', names: ['DOB', 'D.O.B.', 'Birth date', 'Birthday', 'Born', 'Born on', 'Date of birth (AD)', 'DOB (AD)', 'जन्म मिति (ई.सं.)'] },
      { key: 'nepaliBirthday', label: 'Date of birth (BS)', type: 'nepaliDay', names: ['DOB (BS)', 'DOB BS', 'Birth date (BS)', 'BS date of birth', 'Nepali date of birth', 'Date of birth (Nepali)', 'Date of birth (B.S.)', 'जन्म मिति', 'जन्ममिति', 'जन्म मिति (वि.सं.)'] },
      { key: 'age', label: 'Age', type: 'age', names: ['Age (years)', 'Years', 'उमेर'] },
      { key: 'address', label: 'Address', names: ['Full address', 'Location', 'City', 'ठेगाना'] },
      { key: 'nationalId', label: 'ID card number', type: 'code', names: ['ID card no', 'Identity card no', 'Identity card number', 'Citizenship', 'Citizenship no', 'Citizenship number', 'National ID', 'National ID number', 'NID', 'नागरिकता नं', 'नागरिकता नम्बर'] },
      { key: 'bloodGroup', label: 'Blood group', type: 'bloodGroup', names: ['Blood', 'Blood type', 'रक्त समूह'] },
      { key: 'email', label: 'Email', type: 'code', names: ['E-mail', 'Email address', 'Mail', 'इमेल'] },
      { key: 'oldNumber', label: 'Old number', type: 'code', names: ['Old no', 'Old patient number', 'Old patient no', 'Patient no', 'Patient number', 'Patient ID', 'File no', 'File number', 'Registration no', 'Registration number', 'Reg no', 'Hospital no', 'Hospital number', 'MRN', 'UHID', 'OPD no', 'Card no', 'दर्ता नं', 'दर्ता नम्बर', 'फाइल नं'] },
    ],
    examples: [
      { name: 'EXAMPLE Sita Thapa', gender: 'FEMALE', phone: '9800000001', dateOfBirth: '1990-04-25', address: 'Bharatpur 10, Chitwan', nationalId: '12-34-56-78901', bloodGroup: 'O+', email: 'sita@example.com', oldNumber: 'A-1024' },
      { name: 'EXAMPLE Ram Gurung', gender: 'MALE', phone: '014000002', nepaliBirthday: '2035-01-15', address: 'Lazimpat, Kathmandu', oldNumber: 'A-1025' },
    ],
  },

  medicines: {
    kind: 'MEDICINES',
    title: 'Medicines and their stock',
    columns: [
      { key: 'name', label: 'Name', required: true, names: ['Medicine', 'Medicine name', 'Name of medicine', 'Drug', 'Drug name', 'Brand', 'Brand name', 'Item', 'Item name', 'Product', 'Product name', 'औषधि', 'औषधिको नाम', 'नाम'] },
      { key: 'strength', label: 'Strength', names: ['Power'] },
      { key: 'form', label: 'Form', type: 'choice', required: true, names: ['Dosage form', 'Type', 'Kind', 'प्रकार'], choices: { TABLET: ['Tablet', 'Tab', 'Tabs', 'Tablets', 'ट्याब्लेट'], CAPSULE: ['Capsule', 'Cap', 'Caps', 'Capsules', 'क्याप्सुल'], SYRUP: ['Syrup', 'Syp', 'Suspension', 'Susp', 'Liquid', 'सिरप'], INJECTION: ['Injection', 'Inj', 'Vial', 'Ampoule', 'Amp', 'सुई'], CREAM: ['Cream', 'Ointment', 'Oint', 'Gel', 'मलम'], DROPS: ['Drops', 'Drop', 'Eye drops', 'Ear drops', 'थोपा'], INHALER: ['Inhaler', 'Inh', 'Rotacap'], OTHER: ['Other', 'Others', 'अन्य'] } },
      { ...PRICE, names: [...PRICE.names, 'Price of one', 'Unit price'] },
      { key: 'pricePrinted', label: 'Price is printed on the pack', ...YES_NO, names: ['Price printed', 'Printed price', 'Tax included'] },
      { key: 'saleRule', label: 'Who may buy it', type: 'choice', names: ['Sale rule', 'Prescription', 'Schedule'], choices: { ANYONE: ['Anyone', 'OTC', 'Without a prescription', 'No prescription'], PRESCRIPTION: ['With a prescription', 'Prescription', 'Rx'], CONTROLLED: ['Controlled', 'Controlled: prescription and register', 'Narcotic', 'Psychotropic'] } },
      { key: 'lowStockAt', label: 'Warn at', type: 'number', names: ['Low stock level', 'Warn when this many are left', 'Reorder level', 'Minimum stock', 'Min stock', 'Minimum'] },
      { key: 'contains', label: 'Contains', names: ['Generic', 'Generic name', 'Composition', 'Salt'] },
      { key: 'isHighAlert', label: 'High-alert', ...YES_NO, names: ['High alert medicine', 'High alert'] },
      { key: 'isTimeCritical', label: 'Time-critical', ...YES_NO, names: ['Time critical medicine', 'Time critical'] },
      ...stockColumns(true),
    ],
    examples: [
      { name: 'EXAMPLE Paracetamol', strength: '500 mg', form: 'TABLET', price: 2, pricePrinted: true, saleRule: 'ANYONE', lowStockAt: 200, contains: 'Paracetamol', isHighAlert: false, isTimeCritical: false, batchNo: 'PCM-27A', expiresOn: '2035-06-30', quantity: 1000, unitCost: 1.25 },
      { name: 'EXAMPLE Paracetamol', strength: '500 mg', form: 'TABLET', price: 2, pricePrinted: true, saleRule: 'ANYONE', lowStockAt: 200, contains: 'Paracetamol', isHighAlert: false, isTimeCritical: false, batchNo: 'PCM-28C', expiresOn: '2036-01-31', quantity: 500, unitCost: 1.3 },
    ],
  },

  services: {
    kind: 'SERVICES',
    title: 'Price list',
    columns: [{ key: 'name', label: 'Name', required: true, names: ['Service', 'Service name', 'Particulars', 'Description', 'Item', 'सेवा', 'सेवाको नाम', 'विवरण', 'नाम'] }, PRICE],
    examples: [{ name: 'EXAMPLE Dressing, small', price: 300 }, { name: 'EXAMPLE Plaster of the arm', price: 1500.5 }],
  },

  'lab-tests': {
    kind: 'LAB_TESTS',
    title: 'Laboratory tests',
    columns: [
      { key: 'name', label: 'Test', required: true, names: ['Test name', 'Name of test', 'Name', 'Investigation', 'जाँच', 'परीक्षण'] },
      { key: 'sample', label: 'Sample', type: 'choice', required: true, names: ['Specimen', 'Sample type', 'नमुना'], choices: { BLOOD: ['Blood', 'Serum', 'Plasma', 'Whole blood', 'रगत'], URINE: ['Urine', 'पिसाब'], STOOL: ['Stool', 'दिसा'], SPUTUM: ['Sputum', 'खकार'], SWAB: ['Swab'], OTHER: ['Other', 'Others', 'अन्य'] } },
      PRICE,
      { key: 'partName', label: 'Part', required: true, names: ['Parameter', 'Part name', 'Component', 'Measures', 'Analyte'] },
      { key: 'unit', label: 'Unit', names: ['Units', 'एकाइ'] },
      { key: 'isText', label: 'Answered in words', ...YES_NO, names: ['Answer in words', 'Text'] },
      { key: 'normalText', label: 'Usual answer', names: ['Normal answer', 'Normal text'] },
      { key: 'menLow', label: 'Men from', type: 'number', names: ['Men low', 'Male low', 'Male from', 'Normal low men'] },
      { key: 'menHigh', label: 'Men to', type: 'number', names: ['Men high', 'Male high', 'Male to', 'Normal high men'] },
      { key: 'womenLow', label: 'Women from', type: 'number', names: ['Women low', 'Female low', 'Female from', 'Normal low women'] },
      { key: 'womenHigh', label: 'Women to', type: 'number', names: ['Women high', 'Female high', 'Female to', 'Normal high women'] },
      { key: 'childLow', label: 'Children from', type: 'number', names: ['Child low', 'Children low', 'Child from', 'Normal low children'] },
      { key: 'childHigh', label: 'Children to', type: 'number', names: ['Child high', 'Children high', 'Child to', 'Normal high children'] },
      { key: 'criticalLow', label: 'Critical below', type: 'number', names: ['Critical low', 'Panic low'] },
      { key: 'criticalHigh', label: 'Critical above', type: 'number', names: ['Critical high', 'Panic high'] },
      { key: 'criticalText', label: 'Critical answers', names: ['Critical answer', 'Critical text'] },
    ],
    examples: [
      { name: 'EXAMPLE Blood count', sample: 'BLOOD', price: 400, partName: 'Haemoglobin', unit: 'g/dL', isText: false, menLow: 1, menHigh: 2, womenLow: 1, womenHigh: 2, childLow: 1, childHigh: 2, criticalLow: 0.5, criticalHigh: 3 },
      { name: 'EXAMPLE Blood count', sample: 'BLOOD', price: 400, partName: 'Malaria parasite', isText: true, normalText: 'Not seen', criticalText: 'Seen' },
    ],
  },

  'imaging-studies': {
    kind: 'IMAGING_STUDIES',
    title: 'X-rays and scans',
    columns: [
      { key: 'name', label: 'Examination', required: true, names: ['Name', 'Study', 'Exam', 'Investigation', 'नाम'] },
      { key: 'kind', label: 'Kind', type: 'choice', required: true, names: ['Type', 'Modality', 'प्रकार'], choices: { XRAY: ['X-ray', 'Xray', 'XR', 'Digital X-ray', 'एक्सरे'], ULTRASOUND: ['Ultrasound', 'USG', 'US', 'Sonography', 'भिडियो एक्सरे'], CT: ['CT scan', 'CT'], MRI: ['MRI', 'MR'], MAMMOGRAM: ['Mammogram', 'Mammography'], ECHO: ['Echocardiogram', 'Echo'], OTHER: ['Other', 'Others', 'अन्य'] } },
      PRICE,
      { key: 'preparation', label: 'What the patient does beforehand', names: ['Preparation', 'Instructions'] },
    ],
    examples: [{ name: 'EXAMPLE Chest X-ray', kind: 'XRAY', price: 600 }, { name: 'EXAMPLE Ultrasound, abdomen', kind: 'ULTRASOUND', price: 1500, preparation: 'Nothing to eat for 6 hours' }],
  },

  suppliers: {
    kind: 'SUPPLIERS',
    title: 'Suppliers',
    columns: [
      { key: 'name', label: 'Name', required: true, names: ['Supplier', 'Supplier name', 'Company', 'Vendor', 'Party', 'Party name', 'नाम'] },
      { key: 'contact', label: 'Contact person', names: ['Contact name', 'Contact', 'सम्पर्क व्यक्ति'] },
      { key: 'phone', label: 'Phone', type: 'code', names: ['Phone no', 'Phone number', 'Mobile', 'Mobile no', 'Telephone', 'Contact no', 'Contact number', 'फोन', 'मोबाइल'] },
      { key: 'email', label: 'Email', type: 'code', names: ['E-mail', 'Email address', 'इमेल'] },
      { key: 'address', label: 'Address', names: ['Location', 'ठेगाना'] },
      { key: 'panVat', label: 'PAN or VAT number', type: 'code', names: ['PAN', 'VAT', 'PAN no', 'VAT no', 'PAN number', 'VAT number', 'PAN/VAT', 'PAN/VAT no', 'पान नं', 'प्यान नं'] },
    ],
    examples: [
      { name: 'EXAMPLE Himal Pharma', contact: 'Gita Rai', phone: '014000003', email: 'office@example.com', address: 'Teku, Kathmandu', panVat: '300000001' },
      { name: 'EXAMPLE Lumbini Surgical', phone: '9800000004', address: 'Butwal' },
    ],
  },

  'store-items': {
    kind: 'STORE_ITEMS',
    title: 'Things of the general store',
    columns: [
      { key: 'name', label: 'Name', required: true, names: ['Item', 'Item name', 'What it is', 'Particulars', 'Description', 'सामान', 'नाम'] },
      { key: 'unit', label: 'Counted in', required: true, names: ['Unit', 'UOM', 'Unit of measure', 'एकाइ'] },
      { key: 'category', label: 'Category', type: 'choice', required: true, names: ['Group', 'Type', 'प्रकार'], choices: { MEDICAL: ['Medical supplies', 'Medical', 'Surgical'], LINEN: ['Linen'], STATIONERY: ['Stationery', 'Stationary', 'Office'], CLEANING: ['Cleaning material', 'Cleaning'], OTHER: ['Other', 'Others', 'अन्य'] } },
      { key: 'lowAt', label: 'Lowest amount to keep', type: 'number', names: ['Lowest amount', 'Warn at', 'Reorder level', 'Minimum stock', 'Min stock', 'Minimum'] },
      { key: 'place', label: 'Where it lies', names: ['Place', 'Shelf', 'Rack', 'Location'] },
      { key: 'note', label: 'Note', names: ['Notes', 'Remarks', 'कैफियत'] },
      ...stockColumns(false),
    ],
    examples: [
      { name: 'EXAMPLE Gloves, size M', unit: 'box', category: 'MEDICAL', lowAt: 10, place: 'Shelf B2', batchNo: 'GL-115', expiresOn: '2035-12-31', quantity: 40, unitCost: 450 },
      { name: 'EXAMPLE Bed sheet', unit: 'piece', category: 'LINEN', lowAt: 20, place: 'Linen room', note: 'White', quantity: 120, unitCost: 385.5 },
    ],
  },
};
