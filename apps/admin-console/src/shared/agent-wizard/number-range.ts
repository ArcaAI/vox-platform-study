/**
 * TASK-1094 minor — what is wrong with a number parameter, in words (`null` = fine or empty).
 *
 * The bounds are the contract's own leaf schema (`minimum` / `maximum` / `type`), never a literal
 * here. The `min` / `max` attributes alone validate nothing a user can see, so both parameter
 * editors (the wizard's simple form and the draft's schema form) render this inline.
 */
export function numberRangeProblem(schema: { type?: unknown; minimum?: unknown; maximum?: unknown }, value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'number' || Number.isNaN(value)) return 'Enter a number.';
  const min = typeof schema.minimum === 'number' ? schema.minimum : undefined;
  const max = typeof schema.maximum === 'number' ? schema.maximum : undefined;
  if ((min !== undefined && value < min) || (max !== undefined && value > max)) {
    if (min !== undefined && max !== undefined) return `Enter a value between ${min} and ${max}.`;
    if (min !== undefined) return `Enter a value of at least ${min}.`;
    return `Enter a value of at most ${max}.`;
  }
  if (schema.type === 'integer' && !Number.isInteger(value)) return 'Enter a whole number.';
  return null;
}
