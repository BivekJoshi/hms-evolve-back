/**
 * What the app knows about medicines by itself. It is short on purpose: general
 * textbook knowledge to start from, not a medicine database. Each hospital's
 * pharmacist adds to it in the medicine list ("Contains") and under Medicine safety.
 */

/**
 * Groups, by what their members' names contain. `sharesAllergy`: someone allergic to
 * one of them may react to all. `isDouble`: two of them together are rarely meant.
 */
export const GROUPS = [
  { name: 'Penicillin', sharesAllergy: true, members: ['penicillin', 'amoxicillin', 'amoxycillin', 'ampicillin', 'cloxacillin', 'piperacillin', 'amoxiclav', 'augmentin'] },
  { name: 'Cephalosporin', sharesAllergy: true, members: ['cefa', 'cefe', 'cefi', 'cefo', 'cefp', 'ceft', 'cefu', 'cephalexin', 'cephradine'] },
  { name: 'Sulfa', sharesAllergy: true, members: ['sulfa', 'cotrimoxazole', 'trimoxazole'] },
  { name: 'Macrolide', sharesAllergy: true, members: ['azithromycin', 'clarithromycin', 'erythromycin'] },
  { name: 'Quinolone', sharesAllergy: true, members: ['ciprofloxacin', 'levofloxacin', 'ofloxacin', 'moxifloxacin', 'norfloxacin'] },
  { name: 'Aminoglycoside', sharesAllergy: true, members: ['gentamicin', 'amikacin', 'streptomycin', 'tobramycin', 'neomycin', 'kanamycin'] },
  {
    name: 'NSAID',
    sharesAllergy: true,
    isDouble: true,
    members: ['ibuprofen', 'diclofenac', 'aceclofenac', 'naproxen', 'ketorolac', 'aspirin', 'acetylsalicylic', 'indomethacin', 'indometacin', 'mefenamic', 'etoricoxib', 'celecoxib', 'piroxicam', 'meloxicam', 'nimesulide', 'ketoprofen', 'flurbiprofen'],
  },
  { name: 'Opioid', isDouble: true, members: ['morphine', 'pethidine', 'fentanyl', 'tramadol', 'codeine', 'buprenorphine', 'oxycodone', 'tapentadol', 'methadone', 'pentazocine'] },
  { name: 'Benzodiazepine', isDouble: true, members: ['diazepam', 'lorazepam', 'midazolam', 'clonazepam', 'alprazolam', 'chlordiazepoxide', 'nitrazepam', 'clobazam'] },
  { name: 'ACE inhibitor', isDouble: true, members: ['enalapril', 'ramipril', 'lisinopril', 'captopril', 'perindopril'] },
  { name: 'Angiotensin blocker', isDouble: true, members: ['losartan', 'telmisartan', 'valsartan', 'olmesartan', 'candesartan', 'irbesartan'] },
  { name: 'Statin', isDouble: true, members: ['atorvastatin', 'rosuvastatin', 'simvastatin', 'pravastatin'] },
  { name: 'SSRI', isDouble: true, members: ['fluoxetine', 'sertraline', 'citalopram', 'paroxetine', 'fluvoxamine'] },
  { name: 'Nitrate', members: ['nitroglycerin', 'glyceryl trinitrate', 'isosorbide'] },
  { name: 'Loop diuretic', members: ['furosemide', 'frusemide', 'torsemide', 'torasemide', 'bumetanide'] },
  { name: 'Paracetamol', isDouble: true, members: ['paracetamol', 'acetaminophen'] },
];

/**
 * One medicine, two names: an older one, the American one or a brand everybody says,
 * and the one it is compared by. Found inside longer words too: "noradrenaline".
 */
export const OTHER_NAMES = {
  acetaminophen: 'paracetamol',
  acyclovir: 'aciclovir',
  adrenaline: 'epinephrine',
  albuterol: 'salbutamol',
  amoxycillin: 'amoxicillin',
  chlorpheniramine: 'chlorphenamine',
  cyclosporin: 'ciclosporin',
  frusemide: 'furosemide',
  glyburide: 'glibenclamide',
  lignocaine: 'lidocaine',
  xylocaine: 'lidocaine',
  meperidine: 'pethidine',
  phenobarbitone: 'phenobarbital',
  rifampin: 'rifampicin',
  succinylcholine: 'suxamethonium',
  thiopentone: 'thiopental',
};

/** Medicines that usually get a second check on the ward. Offered to the pharmacist, never set by the app. */
export const USUAL_HIGH_ALERT = [
  'insulin', 'heparin', 'enoxaparin', 'dalteparin', 'warfarin', 'potassium chloride', 'magnesium sulphate', 'calcium gluconate',
  'morphine', 'pethidine', 'fentanyl', 'ketamine', 'propofol', 'midazolam', 'thiopentone', 'suxamethonium', 'succinylcholine', 'vecuronium', 'atracurium', 'rocuronium',
  'adrenaline', 'epinephrine', 'noradrenaline', 'norepinephrine', 'dopamine', 'dobutamine', 'vasopressin', 'amiodarone', 'digoxin', 'lignocaine', 'lidocaine', 'oxytocin',
  'streptokinase', 'alteplase', 'methotrexate', 'cyclophosphamide', 'vincristine', 'cisplatin', 'doxorubicin',
];

/**
 * Medicines whose effect is lost, or turns into harm, when a dose comes late: for blood
 * sugar, clotting, fits, Parkinson's and transplants. Offered too, never set by the app.
 */
export const USUAL_TIME_CRITICAL = [
  'insulin', 'glargine', 'aspart', 'lispro', 'degludec', 'detemir',
  'heparin', 'enoxaparin', 'dalteparin', 'fondaparinux', 'warfarin', 'apixaban', 'rivaroxaban', 'dabigatran',
  'phenytoin', 'levetiracetam', 'valproate', 'valproic acid', 'carbamazepine', 'lamotrigine', 'lacosamide', 'phenobarbitone', 'phenobarbital',
  'levodopa', 'carbidopa', 'pramipexole', 'ropinirole', 'pyridostigmine',
  'tacrolimus', 'ciclosporin', 'cyclosporine', 'mycophenolate', 'sirolimus', 'everolimus',
];

/** Pairs most hospitals want a warning for. Offered to the pharmacist, who adds those they agree with. */
export const USUAL_PAIRS = [
  ['Warfarin', 'NSAID', 'Bleeding, above all from the stomach'],
  ['Warfarin', 'Metronidazole', 'Warfarin works more strongly: bleeding. Check the INR'],
  ['Warfarin', 'Sulfa', 'Warfarin works more strongly: bleeding. Check the INR'],
  ['Nitrate', 'Sildenafil', 'Blood pressure can fall dangerously'],
  ['Nitrate', 'Tadalafil', 'Blood pressure can fall dangerously'],
  ['Opioid', 'Benzodiazepine', 'Breathing can slow or stop'],
  ['Methotrexate', 'Sulfa', 'Harm to the bone marrow'],
  ['Methotrexate', 'NSAID', 'Methotrexate builds up and becomes toxic'],
  ['ACE inhibitor', 'Spironolactone', 'Potassium can rise too high'],
  ['ACE inhibitor', 'Potassium chloride', 'Potassium can rise too high'],
  ['Statin', 'Clarithromycin', 'Muscle damage'],
  ['SSRI', 'Tramadol', 'Serotonin syndrome, and fits'],
  ['Lithium', 'NSAID', 'Lithium builds up and becomes toxic'],
  ['Digoxin', 'Amiodarone', 'Digoxin builds up and becomes toxic'],
  ['Aminoglycoside', 'Loop diuretic', 'Harm to hearing and kidneys'],
  ['Theophylline', 'Ciprofloxacin', 'Theophylline builds up: fits, uneven heartbeat'],
];
