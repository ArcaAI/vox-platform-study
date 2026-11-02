/**
 * TASK-1119 — the register of drugs an earlier dated record stopped.
 *
 * Every record line below is copied from the TASK-1118 synthetic test data (`testdata/*.json`,
 * `previous_case_notes`), and every transcript line from its `encounters_*`. Names are synthetic.
 */
import { describe, expect, it } from 'vitest';

import { datedRecordsOf, stoppedMedicationRegister, type DatedRecord } from '../medication-status';
import { NOTE_CLINICAL_GUARDS_DEFAULT } from '../../../settings-registry/descriptors/consultation-note-composition.descriptors';

const TODAY = '2026-11-02';
const register = (records: DatedRecord[], todayLines: string[] = [], consultationDay: string | null = TODAY) =>
  stoppedMedicationRegister({ records, todayLines, consultationDay, vocabulary: NOTE_CLINICAL_GUARDS_DEFAULT.medication });
const drugs = (records: DatedRecord[], todayLines: string[] = [], consultationDay: string | null = TODAY) =>
  register(records, todayLines, consultationDay)
    .filter((entry) => entry.status === 'stopped')
    .map((entry) => entry.drug);

const GEN: DatedRecord[] = [
  { date: '2025-10-10', text: 'On Metformin 1000 mg BD, Amlodipine 5 mg OD, Atorvastatin 20 mg HS, Levothyroxine 25 mcg OD.' },
  {
    date: '2026-05-05',
    text: 'Current medicines: Tab Metformin 1000 mg BD, Tab Glimepiride 2 mg OD (increased from 1 mg on 10-Mar-2026), Tab Amlodipine 5 mg OD, Tab Atorvastatin 40 mg HS, Tab Aspirin 75 mg OD. Not on levothyroxine (stopped 20-Nov-2025 after normal repeat thyroid profile).\n- Continue Metformin 1000 mg BD, Glimepiride 2 mg OD for now, Atorvastatin 40 mg HS, Aspirin 75 mg OD.',
  },
  {
    date: '2026-07-14',
    text: 'Current Rx before visit: Metformin 1000 mg BD, Glimepiride 2 mg OD before breakfast, Amlodipine 5 mg OD, Telmisartan 40 mg OD, Atorvastatin 40 mg HS, Aspirin 75 mg OD.\n\nPlan:\n1. STOP Tab Glimepiride 2 mg (hypoglycaemia).\n2. START Tab Sitagliptin 100 mg OD after breakfast.\n3. Continue Metformin 1000 mg BD, rest same.',
  },
  {
    date: '2026-09-23',
    text: 'No hypoglycaemic spells since glimepiride was stopped. Rx continued: Tab Metformin 1000 mg BD after food, Tab Sitagliptin 100 mg OD, Tab Amlodipine 5 mg OD, Tab Telmisartan 40 mg OD, Tab Atorvastatin 40 mg HS, Tab Aspirin 75 mg OD after lunch.',
  },
];

describe('stoppedMedicationRegister — AC-7, what a record stopped', () => {
  it('glimepiride: the note that stopped it, not the later note that mentions the stop', () => {
    const entry = register(GEN).find((item) => item.drug === 'glimepiride');
    expect(entry).toMatchObject({ stoppedOn: '2026-07-14', sourceDate: '2026-07-14', status: 'stopped', route: 'oral' });
    expect(drugs(GEN)).not.toContain('metformin');
  });

  it('levothyroxine: the date the record states, in the record that states it', () => {
    expect(register(GEN).find((item) => item.drug === 'levothyroxine')).toMatchObject({
      stoppedOn: '2025-11-20',
      sourceDate: '2026-05-05',
      status: 'stopped',
    });
  });

  it('montelukast: an imperative STOP with its route form and no dose on the line', () => {
    const records = [
      { date: '2026-06-18', text: 'Add tab montelukast 10 mg at night.' },
      {
        date: '2026-08-13',
        text: 'Impression: montelukast-associated neuropsychiatric side effects. Plan: STOP tab montelukast today. Continue tab levocetirizine 10 mg at night.',
      },
    ];
    expect(register(records)).toEqual([{ drug: 'montelukast', route: 'oral', stoppedOn: '2026-08-13', sourceDate: '2026-08-13', status: 'stopped' }]);
  });

  it('diclofenac: "diclofenac STOPPED", and a later narrative mention keeps the first date', () => {
    const records = [
      { date: '2026-02-16', text: 'Plan: diclofenac 50 mg oral twice daily after food for 7 days for pain, then as needed;' },
      {
        date: '2026-05-18',
        text: 'Medicines: she had been taking diclofenac 50 mg oral twice daily after food, started in February for breast pain, and developed epigastric burning and nausea for two weeks; diclofenac STOPPED.',
      },
      { date: '2026-10-26', text: 'Earlier diclofenac stopped in May because of gastritis;' },
    ];
    expect(register(records).find((item) => item.drug === 'diclofenac')).toMatchObject({
      stoppedOn: '2026-05-18',
      sourceDate: '2026-05-18',
      status: 'stopped',
    });
  });

  it('hydroxychloroquine: stopped although the same record lists it as current', () => {
    const records = [
      {
        date: '2026-04-14',
        text: 'Current Rx: Tab Methotrexate 15 mg once weekly (Saturday), Tab Folic acid 5 mg once weekly (Monday), Tab Hydroxychloroquine 200 mg BD, Tab Etoricoxib 60 mg OD prn.\n1. STOP Tab Hydroxychloroquine - no proven benefit in PsA and no benefit seen after 26 months.',
      },
    ];
    expect(drugs(records)).toEqual(['hydroxychloroquine']);
  });

  it('a stop inside a parenthesis, after other clauses, and after a dated verb', () => {
    const records = [
      {
        date: '2026-04-14',
        text: 'START Tab Sulfasalazine 500 mg OD. Treatment history: Naproxen 500 mg BD (2023-24, stopped, replaced by etoricoxib). Sulfasalazine started Nov-2025, titrated to 1 g BD, stopped on 24-Feb-2026 for rash (day 18, no mucosal involvement).',
      },
    ];
    const result = register(records);
    expect(result.find((item) => item.drug === 'naproxen')?.status).toBe('stopped');
    expect(result.find((item) => item.drug === 'sulfasalazine')?.stoppedOn).toBe('2026-02-24');
    expect(result.some((item) => item.drug === 'etoricoxib')).toBe(false);
  });

  it('"off since", "remains off", "already stopped" and a clinician named before the object', () => {
    const records = [
      {
        date: '2026-05-19',
        text: 'Dr. Menon stopped metformin on 2026-05-12 and started sitagliptin 100 mg oral once daily and gliclazide MR 30 mg oral once daily. Spironolactone 25 mg once daily added in February.',
      },
      { date: '2026-10-20', text: 'Spironolactone remains off after hyperkalaemia; Metformin 500 mg off since March.' },
    ];
    const result = register(records);
    expect(result.find((item) => item.drug === 'metformin')?.stoppedOn).toBe('2026-05-12');
    expect(result.find((item) => item.drug === 'spironolactone')?.sourceDate).toBe('2026-10-20');
    expect(result.some((item) => item.drug === 'sitagliptin')).toBe(false);
  });

  it('one replaced drug only: "Ramipril stopped and replaced by telmisartan 20 mg"', () => {
    expect(
      drugs([{ date: '2023-10-24', text: 'Dry cough on ramipril 2.5 mg. Ramipril stopped and replaced by telmisartan 20 mg once daily.' }]),
    ).toEqual(['ramipril']);
  });

  it('a later record restarting it clears the stop; a later narrative mention does not', () => {
    const stopped = { date: '2026-01-10', text: 'Tab Aspirin 75 mg OD. STOP Tab Aspirin.' };
    expect(drugs([stopped, { date: '2026-03-10', text: 'Restarted tab aspirin 75 mg OD after cardiology review.' }])).toEqual([]);
    expect(drugs([stopped, { date: '2026-03-10', text: 'Current Rx: Tab Aspirin 75 mg OD, Tab Metformin 500 mg BD.' }])).toEqual([]);
    expect(drugs([stopped, { date: '2026-03-10', text: 'No bleeding since aspirin was stopped.' }])).toEqual(['aspirin']);
    expect(drugs([stopped, { date: '2026-03-10', text: 'No aspirin. Avoid aspirin and all NSAIDs.' }])).toEqual(['aspirin']);
  });

  it('a later note retelling the start and the stop keeps the first stop (NEUR)', () => {
    const records = [
      { date: '2025-11-18', text: 'On Tab Flunarizine 10 mg HS. STOP Tab Flunarizine (daytime sedation, depressed mood, weight gain).' },
      {
        date: '2026-07-07',
        text: 'In 2024 neurology labelled vestibular migraine and flunarizine started; in Nov-2025 Dix-Hallpike showed right posterior canal BPPV, diagnosis corrected, flunarizine stopped for drowsiness and low mood.',
      },
    ];
    expect(register(records)).toEqual([{ drug: 'flunarizine', route: 'oral', stoppedOn: '2025-11-18', sourceDate: '2025-11-18', status: 'stopped' }]);
  });

  it('one entry per drug when a title states the stop and the plan states its route (DERM)', () => {
    const records = [
      {
        date: '2026-08-13',
        text: '2026-08-13 · DERMATOLOGY · Dr. X · Review - urticaria, montelukast stopped\nSince starting tab montelukast 10 mg at night. Plan: STOP tab montelukast today.',
      },
    ];
    expect(register(records)).toEqual([{ drug: 'montelukast', route: 'oral', stoppedOn: '2026-08-13', sourceDate: '2026-08-13', status: 'stopped' }]);
  });

  it('records are read oldest first whatever order they arrive in', () => {
    const stopped = { date: '2026-01-10', text: 'Tab Aspirin 75 mg OD. STOP Tab Aspirin.' };
    const restarted = { date: '2026-03-10', text: 'Restarted tab aspirin 75 mg OD.' };
    expect(drugs([restarted, stopped])).toEqual([]);
  });
});

describe('stoppedMedicationRegister — AC-8, today restarts it', () => {
  const STOPPED = [{ date: '2026-07-14', text: 'On Tab Glimepiride 2 mg OD. STOP Tab Glimepiride 2 mg (hypoglycaemia).' }];

  it('a line restarting it takes it off the register', () => {
    expect(drugs(STOPPED, ['We will restart glimepiride one milligram with breakfast.'])).toEqual([]);
    expect(drugs(STOPPED, ['So the plan. Continue all current medicines: apixaban twice daily, glimepiride one milligram.'])).toEqual([]);
  });

  it("keeps the stop on what is no restart (the test data's own lines)", () => {
    for (const line of [
      'Glimepiride?',
      'Five, I am not restarting glimepiride, because of the sugar drops in July.',
      'I would like to ask, can I start glimepiride again? Maybe with food?',
      'I considered restarting glimepiride to cut the sugars, but your potassium is 5.4, so not now.',
      'And glimepiride, doctor? Can we restart?',
      'I will not restart glimepiride today.',
      'Not after glimepiride was stopped.',
      'then that day skip furosemide, glimepiride when it is restarted',
      'Glimepiride, are you taking?',
      'Dr. Kumar started two new medicines for the heart, glimepiride and spironolactone.',
      'Not restarted: spironolactone, glimepiride, clopidogrel, metformin, any NSAID.',
    ]) {
      expect(drugs(STOPPED, [line])).toEqual(['glimepiride']);
    }
  });

  it('a patient still taking it is no restart: it stays on the register', () => {
    expect(drugs(STOPPED, ['I am still taking glimepiride every morning.'])).toEqual(['glimepiride']);
  });
});

describe('stoppedMedicationRegister — AC-8a, stop wording that stops nothing', () => {
  it.each([
    ['Counselled about not stopping the spray abruptly. Fluticasone nasal spray 50 mcg two sprays daily.'],
    ['Patient asked about stopping medicines once sugar is normal. Metformin 500 mg BD.'],
    ['Return at once for nose bleeds that do not stop. Tranexamic acid 500 mg TDS.'],
    ['Patient told that the side effect does not recur after stopping the medicine. Levocetirizine 10 mg.'],
    ['Patient stopped smoking. Amlodipine 5 mg OD.'],
    ['Earlier label of probable fibroadenoma is withdrawn. Amlodipine 5 mg once daily.'],
    ['Do not stop metformin 500 mg without advice.'],
    ['Metformin 500 mg BD to be stopped if eGFR falls below 30.'],
    ['Consider stopping amlodipine 5 mg if the swelling persists.'],
  ])('%s', (text) => {
    expect(register([{ date: '2026-01-01', text }])).toEqual([]);
  });
});

describe('stoppedMedicationRegister — AC-8b, a planned stop', () => {
  const SURG = [
    {
      date: '2026-02-17',
      text: 'Taking Tab Pantoprazole 40 mg OD. Plan: STOP Tab Diclofenac - patient not to take any NSAID. Tab Diclofenac 50 mg SOS. Continue Tab Pantoprazole 40 mg OD before breakfast for 2 more weeks then stop.',
    },
  ];

  it('its time has not passed: current, no entry', () => {
    expect(register(SURG, [], '2026-02-20').find((item) => item.drug === 'pantoprazole')).toBeUndefined();
    expect(register(SURG, [], '2026-02-20').find((item) => item.drug === 'diclofenac')?.status).toBe('stopped');
  });

  it('its time has passed: a planned stop, never a stated one', () => {
    expect(register(SURG, [], TODAY).find((item) => item.drug === 'pantoprazole')).toEqual({
      drug: 'pantoprazole',
      route: 'oral',
      stoppedOn: '2026-03-03',
      sourceDate: '2026-02-17',
      status: 'stop_planned',
    });
  });

  it('a date that cannot be worked out: a planned stop with no date', () => {
    const records = [{ date: '2026-02-17', text: 'Tab Pantoprazole 40 mg OD for a while, then stop.' }];
    expect(register(records)).toEqual([{ drug: 'pantoprazole', route: 'oral', stoppedOn: null, sourceDate: '2026-02-17', status: 'stop_planned' }]);
  });

  it('no consultation day: the date is known, whether it passed is not', () => {
    expect(register(SURG, [], null).find((item) => item.drug === 'pantoprazole')?.status).toBe('stop_planned');
  });
});

describe('stoppedMedicationRegister — AC-8c, a hold that ended', () => {
  it('telmisartan held 5 days then restarted: current at the restart dose; furosemide held for 3 days: a pause', () => {
    const records = [
      {
        date: '2026-04-28',
        text: 'On telmisartan 20 mg once daily and furosemide 40 mg once daily, naproxen 250 mg. Naproxen STOPPED, furosemide held for 3 days, hydration advised, telmisartan held 5 days then restarted at 20 mg.',
      },
    ];
    expect(register(records).map((item) => item.drug)).toEqual(['naproxen']);
  });

  it('an open-ended hold is a stop until something restarts it', () => {
    expect(drugs([{ date: '2026-04-28', text: 'Telmisartan 20 mg once daily held.' }])).toEqual(['telmisartan']);
  });
});

describe('stoppedMedicationRegister — AC-8d, same substance, other route', () => {
  const HEME = [
    { date: '2025-12-18', text: 'Plan: continue oral iron (ferrous ascorbate 100 mg with folic acid) twice daily after food.' },
    {
      date: '2026-02-05',
      text: 'She had stopped oral ferrous ascorbate herself three weeks ago due to epigastric burning and constipation; oral iron formally discontinued because of intolerance. Plan: injection ferric carboxymaltose 1000 mg IV in 100 ml normal saline over 20 minutes given in day care today. Continue folic acid 5 mg once daily.',
    },
    {
      date: '2026-04-30',
      text: 'Review three months after intravenous iron. Oral iron remains stopped because of the earlier intolerance and is not to be restarted. Plan: no further iron needed now.',
    },
  ];

  it('oral iron and its product are on the register, with the route; folic acid and the IV product are not', () => {
    const result = register(HEME);
    expect(result).toEqual(
      expect.arrayContaining([
        { drug: 'iron', route: 'oral', stoppedOn: '2026-02-05', sourceDate: '2026-02-05', status: 'stopped' },
        { drug: 'ferrous ascorbate', route: 'oral', stoppedOn: '2026-02-05', sourceDate: '2026-02-05', status: 'stopped' },
      ]),
    );
    expect(result.map((item) => item.drug)).not.toEqual(expect.arrayContaining(['folic acid']));
    expect(result.map((item) => item.drug)).not.toEqual(expect.arrayContaining(['ferric carboxymaltose']));
  });

  it('IV iron given later does not clear the oral stop; oral iron restarted does', () => {
    const given = { date: '2026-06-01', text: 'Started iron sucrose 200 mg intravenous on alternate days; continue intravenous iron.' };
    expect(drugs([...HEME, given])).toContain('iron');
    const restarted = { date: '2026-06-01', text: 'Restarted oral iron with food.' };
    expect(drugs([...HEME, restarted])).not.toContain('iron');
  });
});

describe('datedRecordsOf', () => {
  it("reads the clinic's previous visits, each under its heading date, and skips an undated one", () => {
    const records = datedRecordsOf(
      [
        {
          key: 'previous_visits',
          label: 'Previous visits stated by the clinic',
          text: '2026-08-13 · DERMATOLOGY · Dr. X · Review\nPlan: STOP tab montelukast today.\n\nlast monsoon · ENT · Dr. Y · Review\nSTOP tab cetirizine.',
        },
      ],
      TODAY,
    );
    expect(records).toEqual([{ date: '2026-08-13', text: '2026-08-13 · DERMATOLOGY · Dr. X · Review\nPlan: STOP tab montelukast today.' }]);
  });

  it('an earlier visit today is dated the consultation day; a pre-summary or carry-forward is not a dated record', () => {
    const background = [
      { key: 'same_day_prequel', label: 'Earlier visit(s) today', text: '### Earlier visit today (09:10, status CLOSED)\nSTOP tab aspirin.' },
      { key: 'prior_visit_summary', label: 'Prior visit summary', text: 'STOP tab metformin.' },
      { key: 'style_reference', label: 'Style', text: 'STOP tab metformin.' },
    ];
    expect(datedRecordsOf(background, TODAY)).toEqual([{ date: TODAY, text: '### Earlier visit today (09:10, status CLOSED)\nSTOP tab aspirin.' }]);
    expect(datedRecordsOf(background, null)).toEqual([]);
  });
});

describe('stoppedMedicationRegister — review keep-fixtures: a stop with a condition or an end is no stop', () => {
  const ON = 'On Tab Metformin 500 mg BD, Tab Allopurinol 100 mg OD, Tab Aspirin 75 mg OD.';
  const record = (line: string): DatedRecord[] => [{ date: '2026-05-05', text: `${ON} ${line}` }];

  it.each([
    'Stop allopurinol if rash develops.',
    'Stop allopurinol 100 mg if rash develops.',
    'Stop allopurinol immediately if rash develops.',
    'If rash develops, stop allopurinol.',
    'Stop allopurinol in case of rash.',
  ])('a conditional stop: %s', (line) => {
    expect(drugs(record(line))).toEqual([]);
  });

  it.each([
    'Hold metformin for 48 hours after contrast.',
    'Stop metformin for 48 hours after contrast.',
    'Hold metformin for 5 days.',
    'Stop aspirin 5 days before colonoscopy.',
    'Stop aspirin before colonoscopy.',
    'Hold aspirin during the procedure.',
  ])('a pause: %s', (line) => {
    expect(drugs(record(line))).toEqual([]);
  });

  it.each(['STOP Tab Aspirin 75 mg (bleeding).', 'Aspirin stopped 5 days ago.', 'Stop aspirin. Review in 2 weeks.', 'Stop aspirin, start clopidogrel if pain recurs.'])(
    'a stop still registers: %s',
    (line) => {
      expect(drugs(record(line))).toEqual(['aspirin']);
    },
  );

  it.each(['Tab Metformin 1-0-1', 'Tab Metformin 1-0-1 after food.', 'Metformin 1-1-1.', 'Tab Metformin BD.'])('a later record states it in a dosing grid: %s', (line) => {
    const records: DatedRecord[] = [
      { date: '2026-05-05', text: 'Stop Tab Metformin 500 mg.' },
      { date: '2026-08-05', text: line },
    ];
    expect(drugs(records)).toEqual([]);
  });

  it('a clinician going back to the drug today clears the stop', () => {
    const records: DatedRecord[] = [{ date: '2026-05-05', text: 'Stop Tab Metformin 500 mg.' }];
    expect(drugs(records, ['We will go back to metformin 500 mg.'])).toEqual([]);
    expect(drugs(records, ['Should we go back to metformin?'])).toEqual(['metformin']);
  });
});
