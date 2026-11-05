/** TASK-1157 AC-22 — a chosen document template belongs to the text task, so a switch counts it. */
import { describe, expect, it } from 'vitest';
import { INITIAL_WIZARD_STATE, taskSwitchLoses } from '../agent-wizard';

describe('TASK-1157 taskSwitchLoses', () => {
  it('counts a chosen document template as an answer a switch would lose', () => {
    expect(taskSwitchLoses(INITIAL_WIZARD_STATE)).toBe(false);
    expect(taskSwitchLoses({ ...INITIAL_WIZARD_STATE, documentTemplateSlug: 'uat_derm_revisit' })).toBe(true);
  });
});
