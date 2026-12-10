/**
 * Telling medical and health-sciences material from everything else. Card
 * writing uses it for the subject's rules (packages/llm/src/medical-rules.ts)
 * and card-density.ts for how many cards the material should get.
 */

/** Words only medicine and the health sciences use: two points each. */
const MEDICAL_TERMS = new RegExp(
  `\\b(?:${[
    // Clinical reasoning
    "(?:differential|clinical) diagnos[ei]s", "diagnostic criteria", "prognosis", "a?etiolog(?:y|ies)", "patho(?:physiology|gnomonic|genesis)", "comorbidit(?:y|ies)",
    "signs and symptoms", "symptomatic", "chief complaint", "physical exam(?:ination)?", "auscultation", "palpation", "red flags?", "triage",
    // Treatment
    "contra-?indicat(?:ed|ions?)", "first-line", "second-line", "empiric(?:al)?(?: \\w+)? (?:therapy|treatment|antibiotics?|coverage)", "prophyla(?:xis|ctic)", "adverse (?:effects?|reactions?|events?)", "pharmaco(?:logy|kinetics?|dynamics?|therapy)",
    "antibiotics?", "anti(?:arrhythmic|epileptic|psychotic|depressant|emetic|fungal|viral|platelet|histamine)s?", "top \\d+ drugs", "anticoag\\w*", "antihypertensives?", "diuretics?", "corticosteroids?", "glucocorticoids?", "vasopressors?", "opioids?", "NSAIDs?", "ACE inhibitors?", "beta[- ]?blockers?", "SSRIs?", "chemotherapy", "immunosuppress\\w*", "vaccin\\w+",
    "intravenous(?:ly)?", "intramuscular(?:ly)?", "subcutaneous(?:ly)?", "m[cg]g?/kg", "units/kg",
    // Findings
    "hyper(?:tension|kal[a]?emia|natr[a]?emia|glyc[a]?emia|calc[a]?emia|thyroidism|trophy)", "hypo(?:tension|kal[a]?emia|natr[a]?emia|glyc[a]?emia|calc[a]?emia|thyroidism|x[a]?emia)", "tachycardi[ac]", "bradycardi[ac]", "arrhythmias?", "dyspn[o]?ea", "o?edema", "jaundice", "cyanosis", "seizures?", "syncope", "h[a]?emorrhag\\w+", "isch[a]?emi[ac]", "infarct\\w*", "necrosis", "fibrosis", "metastas[ei]s", "carcinomas?", "lymphoma", "leuk[a]?emia", "an[a]?emia", "sepsis", "thrombo\\w+", "embol(?:us|ism|i)", "stenosis", "murmurs?", "pals(?:y|ies)", "neuropath(?:y|ies)",
    // Diseases
    "syndromes?", "pneumonia", "asthma", "COPD", "tuberculosis", "meningitis", "diabetes", "diabetic", "ketoacidosis", "heart failure", "myocardial", "atrial fibrillation", "stroke", "cirrhosis", "hepatitis", "pancreatitis", "appendicitis", "nephr(?:itis|otic|itic)", "glomerul\\w+", "endocarditis", "pericardi(?:tis|al)", "arthritis", "pre-?eclampsia", "schizophrenia",
    "(?:toxicity|overdose)", "[a-z]{3,}(?:ectomy|ostomy|uria)", "(?:col|neur|derm|gastr|bronch|cyst|vascul|oste|cellul|ot|sinus)[a-z]{0,5}itis", "Crohn'?s?", "acid-base (?:disorders?|disturbances?)",
    // Tests
    "ECGs?", "EKGs?", "MRI", "CT (?:scan|angio\\w*)", "X-rays?", "radiograph\\w*", "echocardiogra\\w+", "biops(?:y|ies)", "lumbar puncture", "CSF", "troponins?", "creatinine", "bilirubin", "INR", "Gram[- ](?:stain|positive|negative)",
    // Anatomy and physiology
    "(?:neuro)?anatomy", "neuroanatomical", "histolog\\w+", "histopatholog\\w+", "embryology", "kinesiology", "brain ?stem", "cranial nerve nuclei", "spinal cord", "corticospinal", "cardiac", "renal", "hepatic", "pulmonary", "ventric(?:le|les|ular)", "aort(?:a|ic)", "arter(?:y|ies|ioles?)", "(?:median|ulnar|radial|vagus|phrenic|femoral|sciatic|cranial|axillary|facial|optic) nerves?", "plexus", "foramen", "ligaments?", "Ottawa \\w+ rules?", "vertebra[el]?", "diaphragm", "pleura[l]?", "humerus", "femur", "nephrons?", "adrenal", "pituitary", "thyroid", "insulin", "glucagon", "aldosterone", "angiotensin", "h[a]?emoglobin", "heart'?s? (?:electrical|conduction|sounds?|valves?|failure|attack)(?: system)?", "blood pressure", "plasma (?:proteins?|volume|concentration|glucose)", "extracellular fluid", "cardiac output",
    // Nursing and other professions
    "nurs(?:e|es|ing)", "bedside", "vital signs", "patient (?:teaching|education|counsell?ing)", "counsell?ing points?", "transfusions?",
    "(?:physio|occupational |physical |speech(?: and language)? |radio|respiratory )therap(?:y|ies|ists?)", "rotator cuff", "range of motion", "dental (?:caries|hygien\\w+|pulp|plaque|anatomy|implants?|extractions?)", "dentist(?:ry|s)?", "orthodont\\w+", "endodont\\w+", "periodont\\w+", "pulpitis", "gingiv\\w+", "dentine?", "tooth (?:decay|enamel|extraction)", "fluoride (?:varnish|toothpaste|supplements?)", "optometr\\w+", "glaucoma", "cataracts?", "audiolog\\w+", "podiatr\\w+", "midwi(?:fe|ves|fery)", "dietetics?", "dieti[tc]ians?", "malnutrition", "vitamin (?:[ABCDEK]\\d{0,2} )?deficienc(?:y|ies)", "scurvy", "rickets", "pellagra", "beriberi", "veterinary", "epidemiology", "phlebotomy",
    // Exams and courses
    "USMLE", "COMLEX", "MCCQE", "NCLEX", "NAPLEX", "PANCE", "PLAB", "UKMLA", "INBDE", "step [123] ?(?:CK)?(?= (?:exam|review|deck|cards|pharm|micro|path|prep))", "medical school", "medicine", "residency", "paramedic\\w*", "cardiology", "neurology", "nephrology", "gastroenterology", "endocrinology", "p[a]?ediatrics?", "obstetrics", "gyn[a]?ecology", "psychiatry", "dermatology", "oncology", "h[a]?ematology", "immunology", "surgery", "pathology",
  ].join("|")})\\b`,
  "gi",
);

/** Generic drug names by their stems: metoprolol, lisinopril, ceftriaxone. Two points each. */
const DRUG_NAMES =
  /\b(?:[a-z]{2,}(?:olol|prils?|sartan|statin|dipine|prazole|cillin|mycin|micin|floxacin|cycline|conazole|[cn][iy]clovir|[nt][ae]vir|buvir|parin|xaban|gatran|gliptin|gliflozin|glutide|zosin|triptan|setron|azepam|azolam|barbital|caine|curium|curonium|tinib|ciclib|[lx]?[iu]mab|semide|thiazide|profen|oxetine|triptyline|thromycin|penem|platin|rubicin|cristine|dronate|sone|solone)|cef[a-z]{4,}|cephal(?:exin|osporins?)|(?:famo|rani|cime|niza)tidine|warfarin|heparin|digoxin|lithium carbonate|metformin|morphine|fentanyl|naloxone|epinephrine|adrenaline|atropine|amiodarone|acetaminophen|paracetamol|ibuprofen|aspirin|vancomycin|rifamp(?:in|icin)|ampicillin|furosemide|dexamethasone|prednisone)\b/gi;

/** Words medicine shares with biology, psychology, statistics and daily life: one point each. */
const SHARED_TERMS =
  /\b(?:patients?|clients?|clinical(?:ly)?|diagnos\w+|symptoms?|treat(?:ment|ed)|therap(?:y|ies|eutic)|diseases?|disorders?|drugs?|dos(?:e|es|ing|age)|infections?|infectious|bacteri\w+|virus\w*|acute|chronic|lesions?|inflammat\w+|blood|serum|plasma|heart|lungs?|liver|kidneys?|brain|muscles?|nerves?|bones?|hormones?|receptors?|health ?care|hospital|doctors?|physicians?|surgical|fractures?|pain|fever|mmHg|mmol\/L|mg\/dL|mg)\b/gi;

/** Most characters read when deciding; a long chunk shows its subject early. */
const DETECT_WINDOW = 12_000;

const distinct = (matches: RegExpMatchArray | null) => new Set((matches ?? []).map((term) => term.toLowerCase().replace(/s$/, "")));

/** How strongly `text` reads as medicine: distinct terms of each kind, each kind capped. */
export function medicalScore(text: string | null | undefined): number {
  const sample = (text ?? "").slice(0, DETECT_WINDOW);
  if (!sample.trim()) return 0;
  return (
    Math.min(20, distinct(sample.match(MEDICAL_TERMS)).size * 2) +
    Math.min(8, distinct(sample.match(DRUG_NAMES)).size * 2) +
    Math.min(6, distinct(sample.match(SHARED_TERMS)).size)
  );
}

/**
 * Whether study material (a source chunk, a topic, a card) is medicine or a
 * health science, basic medical sciences such as physiology and anatomy
 * included. A psychology chapter that mentions patients, or a cell biology
 * passage that names a disease, does not clear the bar for a long text. A short
 * one (a topic line, one card) has little to score, so one clear sign is enough.
 */
export function looksLikeMedicine(text: string | null | undefined): boolean {
  const length = (text ?? "").trim().length;
  if (!length) return false;
  const bar = length < 400 ? 2 : length < 2_000 ? 6 : 10;
  return medicalScore(text) >= bar;
}
