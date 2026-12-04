const SPECIALIZATIONS = [
  'General Physician',
  'Cardiology',
  'Dermatology',
  'Neurology',
  'Orthopedics',
  'Pediatrics',
  'Pulmonology',
  'Gastroenterology',
  'ENT',
  'Psychiatry',
  'Endocrinology',
  'Ophthalmology',
  'Gynecology',
  'Urology'
];

const SPECIALIZATION_ALIASES = {
  'general': 'general physician',
  'general medicine': 'general physician',
  'general practice': 'general physician',
  'general practitioner': 'general physician',
  'gp': 'general physician',
  'internal medicine': 'general physician',
  'family medicine': 'general physician',
  'cardiologist': 'cardiology',
  'cardiac': 'cardiology',
  'dermatologist': 'dermatology',
  'neurologist': 'neurology',
  'orthopedic': 'orthopedics',
  'orthopaedics': 'orthopedics',
  'orthopedist': 'orthopedics',
  'pediatrician': 'pediatrics',
  'paediatrics': 'pediatrics',
  'pulmonologist': 'pulmonology',
  'respiratory': 'pulmonology',
  'gastroenterologist': 'gastroenterology',
  'otolaryngology': 'ent',
  'otolaryngologist': 'ent',
  'ear nose throat': 'ent',
  'psychiatrist': 'psychiatry',
  'endocrinologist': 'endocrinology',
  'ophthalmologist': 'ophthalmology',
  'gynecologist': 'gynecology',
  'gynaecology': 'gynecology',
  'obstetrics and gynecology': 'gynecology',
  'urologist': 'urology'
};

const CANONICAL_BY_NORMALIZED = SPECIALIZATIONS.reduce((acc, spec) => {
  acc[spec.toLowerCase()] = spec;
  return acc;
}, {});

/**
 * Normalize a medical specialization string for case- and synonym-insensitive matching.
 * Returns an empty string when no valid specialization is present.
 */
const normalizeSpecialization = (value) => {
  if (typeof value !== 'string') return '';
  const cleaned = value.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!cleaned) return '';
  return SPECIALIZATION_ALIASES[cleaned] || cleaned;
};

/**
 * Return the canonical display label for known specializations, or trimmed input.
 */
const canonicalizeSpecialization = (value) => {
  const normalized = normalizeSpecialization(value);
  if (!normalized) return '';
  return CANONICAL_BY_NORMALIZED[normalized] || value.trim();
};

/**
 * Compare two specializations safely. Returns false if either is missing.
 */
const specializationsMatch = (doctorSpec, caseSpec) => {
  const normDoctor = normalizeSpecialization(doctorSpec);
  const normCase = normalizeSpecialization(caseSpec);
  return Boolean(normDoctor && normCase && normDoctor === normCase);
};

/**
 * Infer a fallback medical specialization from AI condition or symptom text.
 */
const inferSpecialization = (condition = '', symptoms = '') => {
  const text = `${condition} ${symptoms}`.toLowerCase();
  if (/(chest pain|heart|cardiac|palpitation|hypertension|arrhythmia|angina)/.test(text)) {
    return 'Cardiology';
  }
  if (/(rash|skin|eczema|acne|psoriasis|itching|hives|dermat)/.test(text)) {
    return 'Dermatology';
  }
  if (/(migraine|seizure|numbness|stroke|vertigo|neuro|tremor|memory)/.test(text)) {
    return 'Neurology';
  }
  if (/(fracture|joint|bone|knee|back pain|sprain|arthritis|orthoped)/.test(text)) {
    return 'Orthopedics';
  }
  if (/(asthma|shortness of breath|wheezing|pneumonia|bronchitis|lung|respiratory)/.test(text)) {
    return 'Pulmonology';
  }
  if (/(stomach|abdominal|nausea|vomiting|diarrhea|acid reflux|ulcer|liver|gastr)/.test(text)) {
    return 'Gastroenterology';
  }
  if (/(ear|sinus|tonsil|sore throat|hearing|nasal|ent)/.test(text)) {
    return 'ENT';
  }
  if (/(anxiety|depression|insomnia|panic|mental|psych)/.test(text)) {
    return 'Psychiatry';
  }
  if (/(diabetes|thyroid|hormone|insulin|endocrin)/.test(text)) {
    return 'Endocrinology';
  }
  if (/(vision|eye|blurry|conjunctivitis|cataract|ophthalm)/.test(text)) {
    return 'Ophthalmology';
  }
  if (/(kidney|urinary|uti|bladder|prostate|urol)/.test(text)) {
    return 'Urology';
  }
  return 'General Physician';
};

module.exports = {
  SPECIALIZATIONS,
  normalizeSpecialization,
  canonicalizeSpecialization,
  specializationsMatch,
  inferSpecialization
};
