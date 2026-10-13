/**
 * Live fact ledgers of encounters 1 and 2 of the cluster consultation (ArcaAI, verification run
 * V1), with the transcript lines they cite: keys, kinds, statements, numbers and citations exactly
 * as the extractor stored them.
 */
export interface V1Segment {
  id: string;
  segmentSeq: number;
  encounterSeq: number;
  text: string;
}
export interface V1Fact {
  factId: string;
  key: string;
  kind: 'vital' | 'allergy' | 'medication' | 'dose_change';
  statement: string;
  numbers: Array<{ value: string; unit?: string }>;
  citations: string[];
}

export const V1_SEGMENTS: V1Segment[] = [
  { id: '01a1342d-3046-7003-9241-01a05a1725d6', segmentSeq: 1, encounterSeq: 1, text: 'Good Morning. I am Dr. Menon. What brings you in today?' },
  {
    id: '01a1342d-3fec-76e9-bf84-dbe622cb4261',
    segmentSeq: 2,
    encounterSeq: 1,
    text: 'Good Morning, Dr. I have had chest tightness for about two weeks. Mostly when I climb stairs or walk fast',
  },
  { id: '01a1342d-4b82-7ebb-aec9-33472191da89', segmentSeq: 3, encounterSeq: 1, text: 'Does the pain spread to your arm?' },
  { id: '01a1342d-5930-73e3-a6f8-e40b64c21ebc', segmentSeq: 4, encounterSeq: 1, text: 'jaw or back, any sweating or breathlessness' },
  {
    id: '01a1342d-712b-70ed-bbf3-6d6319decce5',
    segmentSeq: 5,
    encounterSeq: 1,
    text: 'Sometimes it goes to my left arm, I get a little breathless, but no sweating',
  },
  { id: '01a1342d-7eba-73dd-b687-9be4a130f1f6', segmentSeq: 6, encounterSeq: 1, text: 'Do you have any allergies to medicines?' },
  {
    id: '01a1342d-9910-7c28-86c8-0b6726403cda',
    segmentSeq: 7,
    encounterSeq: 1,
    text: 'Yes, I am allergic to penicillin. It gave me a bad rash and swelling of the lips',
  },
  {
    id: '01a1342d-b2c8-7832-96c5-8c6b354fd9e1',
    segmentSeq: 8,
    encounterSeq: 1,
    text: 'Thank you. I will note a penicillin allergy. What medicines do you take regularly?',
  },
  { id: '01a1342d-c899-74aa-908d-9f267106b94e', segmentSeq: 9, encounterSeq: 1, text: 'I take Metformin 500 milligrams twice daily for diabetes' },
  { id: '01a1342d-d82f-789e-b794-b8b2e9c26bb7', segmentSeq: 10, encounterSeq: 1, text: 'and amlodipine 5 milligrams once daily for blood pressure' },
  { id: '01a1342d-e90a-7411-b6bd-ee6e6eb5cf35', segmentSeq: 11, encounterSeq: 1, text: 'Are you taking the Metformin and amlodipine regularly?' },
  { id: '01a1342d-eff0-75a8-a9e6-0aabe94a5620', segmentSeq: 12, encounterSeq: 1, text: 'without missing doses' },
  { id: '01a1342d-f82d-7d50-820e-bc34b40adf6d', segmentSeq: 13, encounterSeq: 1, text: 'Mostly yes' },
  { id: '01a1342e-0389-7727-b6da-a78a4bae7940', segmentSeq: 14, encounterSeq: 1, text: 'Sometimes I forget the evening Metformin' },
  { id: '01a1342e-16b5-7119-bb6a-ac0927e31545', segmentSeq: 15, encounterSeq: 1, text: 'Any history of heart disease in the family, do you smoke?' },
  {
    id: '01a1342e-2e97-7657-900a-b0699a3d9dce',
    segmentSeq: 16,
    encounterSeq: 1,
    text: 'My father had a heart attack at 60. I stopped smoking five years ago',
  },
  { id: '01a1342e-46c4-7884-8960-74489afdd8b8', segmentSeq: 17, encounterSeq: 1, text: 'Your blood pressure today is 152/94 and your pulse is 88' },
  { id: '01a1342e-58b7-7c33-9441-81932fa39346', segmentSeq: 18, encounterSeq: 1, text: 'I am going to order an ECG, a troponin test' },
  { id: '01a1342e-6537-73bf-95c4-6fb921739c3c', segmentSeq: 19, encounterSeq: 1, text: 'a lipid profile, and an HbA1c' },
  {
    id: '01a1342e-8803-710e-a1c1-868ad8dd9a93',
    segmentSeq: 20,
    encounterSeq: 1,
    text: 'I will increase amlodipine to 10mg once daily. and continue metformin 500mg twice daily',
  },
  {
    id: '01a1342f-206d-717a-a15f-b1449d96dfbb',
    segmentSeq: 21,
    encounterSeq: 1,
    text: 'I am all starting Aspirin 75 milligrams once daily. and at a vastatin 40mg at night',
  },
  { id: '01a1342f-2ed8-7b49-b05e-05b3755de852', segmentSeq: 22, encounterSeq: 1, text: 'Is aspirin safe with my penicillin allergy?' },
  { id: '01a1342f-3567-7aba-981c-5d13c0142f73', segmentSeq: 23, encounterSeq: 1, text: 'Yes' },
  { id: '01a1342f-40d4-76f2-aee8-6545f53c82e1', segmentSeq: 24, encounterSeq: 1, text: 'Aspirin is not related to penicillin' },
  {
    id: '01a1342f-600e-7a7d-acc7-fd457969e2ae',
    segmentSeq: 25,
    encounterSeq: 1,
    text: 'please come back with the test results, and go to the emergency department if the pain lasts more than 15 minutes',
  },
  { id: '01a1342f-741d-7392-afc8-736c466664d6', segmentSeq: 26, encounterSeq: 1, text: 'Good Morning. I am Dr. Menon. What brings you in today?' },
  {
    id: '01a1342f-94da-77a0-9fda-7dc2b3c38f64',
    segmentSeq: 27,
    encounterSeq: 1,
    text: 'Good Morning, Dr. I have had chest tightness for about two weeks. Mostly when I climb stairs or walk fast',
  },
  { id: '01a1342f-a078-76af-88b9-583cd10f1f41', segmentSeq: 28, encounterSeq: 1, text: 'Does the pain spread to your arm?' },
  { id: '01a1342f-ad68-7269-b000-7d7e58a58e16', segmentSeq: 29, encounterSeq: 1, text: 'jaw or back, any sweating or breathlessness' },
  {
    id: '01a1342f-c630-7acd-b16a-86d90c732bd8',
    segmentSeq: 30,
    encounterSeq: 1,
    text: 'Sometimes it goes to my left arm, I get a little breathless, but no sweating',
  },
  { id: '01a1342f-d3ca-777e-b864-9f6167bbbb32', segmentSeq: 31, encounterSeq: 1, text: 'Do you have any allergies to medicines?' },
  {
    id: '01a1342f-ef15-7752-9094-10468d2b7b4a',
    segmentSeq: 32,
    encounterSeq: 1,
    text: 'Yes, I am allergic to penicillin. It gave me a bad rash and swelling of the lips',
  },
  {
    id: '01a13430-07cb-7ab9-8315-3aa38ec0942e',
    segmentSeq: 33,
    encounterSeq: 1,
    text: 'Thank you. I will note a penicillin allergy. What medicines do you take regularly?',
  },
  { id: '01a13430-1eb6-76cb-89ee-b5337956db38', segmentSeq: 34, encounterSeq: 1, text: 'I take Metformin 500 milligrams twice daily for diabetes' },
  { id: '01a13430-2d74-7953-84da-063c24bc63aa', segmentSeq: 35, encounterSeq: 1, text: 'and amlodipine 5 milligrams once daily for blood pressure' },
  { id: '01a13430-3232-717e-9589-02a040617e19', segmentSeq: 36, encounterSeq: 1, text: 'Are you taking the Metformin and Amethon?' },
  { id: '01a13434-cdc4-7a98-9f15-6353852a1871', segmentSeq: 37, encounterSeq: 2, text: 'Welcome back' },
  { id: '01a13434-da54-7499-9fe8-04fc2c39a68d', segmentSeq: 38, encounterSeq: 2, text: 'Your ECG is normal and the troponin is negative' },
  { id: '01a13434-e269-7ff8-9488-a6fa6a818a7d', segmentSeq: 39, encounterSeq: 2, text: 'That is good news' },
  { id: '01a13434-eaa3-77d8-a39e-fad16bfb3e06', segmentSeq: 40, encounterSeq: 2, text: 'The chest tightness is better. , okay' },
  {
    id: '01a13435-0de0-79b1-8f17-6042164a4d19',
    segmentSeq: 41,
    encounterSeq: 2,
    text: 'Your HbA1c is 8.2, so I am increasing Metformin to 1000mg/d/ -twice daily',
  },
  { id: '01a13435-1c52-702c-af12-038fbee1d005', segmentSeq: 42, encounterSeq: 2, text: 'Continue Amlodipine 10mg. review in 4 weeks' },
  {
    id: '01a13435-390a-7100-a060-51d7a0b5ba8c',
    segmentSeq: 43,
    encounterSeq: 2,
    text: 'Welcome back. Your ECG is normal and the troponin is negative',
  },
  { id: '01a13435-43af-7640-b36c-9cdb90abb0c1', segmentSeq: 44, encounterSeq: 2, text: 'That is good news. The chest tightness is better' },
  {
    id: '01a13435-5c61-7b44-98e6-98dfc46536c3',
    segmentSeq: 45,
    encounterSeq: 2,
    text: 'Your HbA1c is 8.2. So I am increasing Metformin to 1000mg. Twice there',
  },
];

export const V1_E1_FACTS: V1Fact[] = [
  {
    factId: 'E1-F1',
    key: 'vital:blood_pressure',
    kind: 'vital',
    statement: 'Blood pressure is 152/94.',
    numbers: [{ value: '152' }],
    citations: ['01a1342e-46c4-7884-8960-74489afdd8b8'],
  },
  { factId: 'E1-F2', key: 'vital:pulse', kind: 'vital', statement: 'Pulse is 88.', numbers: [], citations: ['01a1342e-46c4-7884-8960-74489afdd8b8'] },
  {
    factId: 'E1-F4',
    key: 'medication:increase_amlodipine',
    kind: 'dose_change',
    statement: 'Increase amlodipine to 10mg once daily.',
    numbers: [{ value: '10', unit: 'mg' }],
    citations: ['01a1342e-8803-710e-a1c1-868ad8dd9a93'],
  },
  {
    factId: 'E1-F5',
    key: 'medication:continue_metformin',
    kind: 'medication',
    statement: 'Continue metformin 500mg twice daily.',
    numbers: [{ value: '500', unit: 'mg' }],
    citations: ['01a1342e-8803-710e-a1c1-868ad8dd9a93'],
  },
  {
    factId: 'E1-F6',
    key: 'medication:aspirin',
    kind: 'medication',
    statement: 'Starting Aspirin 75 milligrams once daily.',
    numbers: [{ value: '75', unit: 'mg' }],
    citations: ['01a1342f-206d-717a-a15f-b1449d96dfbb'],
  },
  {
    factId: 'E1-F7',
    key: 'medication:vastatin',
    kind: 'medication',
    statement: 'Starting a vastatin 40mg at night.',
    numbers: [{ value: '40', unit: 'mg' }],
    citations: ['01a1342f-206d-717a-a15f-b1449d96dfbb'],
  },
  {
    factId: 'E1-F12',
    key: 'allergy:penicillin',
    kind: 'allergy',
    statement: 'Allergic to penicillin, gave a bad rash and swelling of the lips.',
    numbers: [],
    citations: ['01a1342d-9910-7c28-86c8-0b6726403cda', '01a1342f-ef15-7752-9094-10468d2b7b4a'],
  },
  {
    factId: 'E1-F13',
    key: 'medication:take_metformin',
    kind: 'medication',
    statement: 'Take Metformin 500 milligrams twice daily for diabetes.',
    numbers: [{ value: '500', unit: 'mg' }],
    citations: ['01a1342d-c899-74aa-908d-9f267106b94e', '01a13430-1eb6-76cb-89ee-b5337956db38'],
  },
  {
    factId: 'E1-F14',
    key: 'medication:take_amlodipine',
    kind: 'medication',
    statement: 'Take amlodipine 5 milligrams once daily for blood pressure.',
    numbers: [{ value: '5', unit: 'mg' }],
    citations: ['01a1342d-c899-74aa-908d-9f267106b94e', '01a13430-1eb6-76cb-89ee-b5337956db38'],
  },
];

export const V1_E2_FACTS: V1Fact[] = [
  {
    factId: 'E2-F1',
    key: 'vital:ecg',
    kind: 'vital',
    statement: 'Your ECG is normal.',
    numbers: [],
    citations: ['01a13434-da54-7499-9fe8-04fc2c39a68d'],
  },
  {
    factId: 'E2-F4',
    key: 'medication:amlodipine',
    kind: 'dose_change',
    statement: 'Continue Amlodipine 10mg.',
    numbers: [{ value: '10', unit: 'mg' }],
    citations: ['01a13435-1c52-702c-af12-038fbee1d005'],
  },
  {
    factId: 'E2-F7',
    key: 'medication:metformin',
    kind: 'dose_change',
    statement: 'Metformin increased to 1000mg/d twice daily.',
    numbers: [{ value: '1000', unit: 'mg' }],
    citations: ['01a13435-0de0-79b1-8f17-6042164a4d19', '01a13435-5c61-7b44-98e6-98dfc46536c3'],
  },
];
