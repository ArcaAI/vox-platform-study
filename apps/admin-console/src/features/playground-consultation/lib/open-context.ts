/**
 * BUG-441 (GitHub issue #68) — the structured context a Playground `open` must carry.
 *
 * A tenant whose governing workflow binds a context schema with a REQUIRED kind (UAT: `encounter`
 * with `doctor_id`, `event_id`, `department_code`, `visit_type`) has its run's `core.trigger`
 * validate the run payload against that schema. The Playground used to open with no `context`, so
 * the run started with `{}`, died at the trigger (`'encounter' is a required property`), and every
 * later superseding run (Generate note after Stop) rebuilt its payload from stored STRUCTURED items
 * that did not exist — no pre-summary, no note.
 *
 * This builds the minimal context from what the console genuinely knows, driven by the schema's own
 * binding markers (`userIdentity`, `department`, `visitType`, `externalRef`) rather than by field
 * names. It is deliberately conservative: when ANY required value cannot be filled it returns
 * `undefined` and the open is exactly what it was before, because a half-filled context would turn a
 * silent failure into a 400 at open.
 *
 * `externalRef` is not decoration: the gateway matches an encounter by it (`openEpisode`). So the
 * event id is deterministic per patient + day + previous visit — repeated opens answer the same
 * consultation, and a revisit gets an id different from the visit it follows.
 */

export interface PlaygroundOpenContextInput {
  /** `definition` of `GET tenants/me/context-schema`; anything unreadable yields no context. */
  definition: unknown;
  /** The effective department's code; `null` when the clinician has none to name. */
  departmentCode: string | null;
  /** The acting clinician (the gateway ignores it for a human caller, but the schema requires it). */
  doctorId: string | null;
  patientId: string;
  /** Present ⇒ a revisit of that consultation. */
  parentConsultationId?: string | null;
  /** Local calendar day, `YYYY-MM-DD`. */
  today: string;
}

type Obj = Record<string, unknown>;

const isObj = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value);
const fieldOf = (binding: unknown): string | null => (isObj(binding) && typeof binding.field === 'string' ? binding.field : null);
const normalise = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '');

function pickVisitType(enumValues: unknown, revisit: boolean): string | null {
  if (!Array.isArray(enumValues)) return null;
  const wanted = revisit ? 'revisit' : 'newvisit';
  const match = enumValues.find((value): value is string => typeof value === 'string' && normalise(value) === wanted);
  return match ?? null;
}

function payloadOf(kind: Obj, input: PlaygroundOpenContextInput): Obj | null {
  const fields = kind.fields;
  if (!isObj(fields) || !isObj(fields.properties) || !Array.isArray(fields.required)) return null;
  const properties = fields.properties;
  const revisit = Boolean(input.parentConsultationId);

  const values: Obj = {};
  const doctor = fieldOf(kind.userIdentity);
  if (doctor && input.doctorId) values[doctor] = input.doctorId;

  const departmentBinding = kind.department;
  const department = isObj(departmentBinding) && departmentBinding.by === 'code' ? fieldOf(departmentBinding) : null;
  if (department && input.departmentCode) values[department] = input.departmentCode;

  const externalRef = fieldOf(kind.externalRef);
  if (externalRef) values[externalRef] = `playground:${input.patientId}:${input.today}:${input.parentConsultationId ?? 'first'}`;

  const visitType = fieldOf(kind.visitType);
  if (visitType && isObj(properties[visitType])) {
    const picked = pickVisitType(properties[visitType].enum, revisit);
    if (picked) values[visitType] = picked;
  }

  // Every required property must be filled; anything the console cannot name aborts the whole kind.
  for (const name of fields.required) {
    if (typeof name !== 'string' || typeof values[name] !== 'string' || values[name] === '') return null;
  }
  return values;
}

/** The `context` to send at open, or `undefined` to send none (today's behaviour). */
export function buildPlaygroundOpenContext(input: PlaygroundOpenContextInput): Record<string, Obj> | undefined {
  const definition = input.definition;
  if (!isObj(definition) || !Array.isArray(definition.kinds)) return undefined;

  const context: Record<string, Obj> = {};
  for (const kind of definition.kinds) {
    if (!isObj(kind) || kind.required !== true || typeof kind.key !== 'string') continue;
    const payload = payloadOf(kind, input);
    if (!payload) return undefined;
    context[kind.key] = payload;
  }
  return Object.keys(context).length > 0 ? context : undefined;
}

/** The local calendar day as `YYYY-MM-DD` (the console's clock, which is the clinician's). */
export function localDay(now: Date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
