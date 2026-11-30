'use client';

/**
 * Workflow settings dialog (TASK-1036 §3.5, OD-4/OD-5): how callers reach the workflow
 * (connections), what starts it on the platform (sources), and its Input shape (the context
 * schema). Writes `graph.settings` through the store (`setSettings`: undoable, marks the graph
 * dirty, persisted by the next Save, checksummed and frozen at publish).
 *
 * Implications are LIVE and come from the contract (`settingsImplications`, WF-SET-001..004): a
 * connection the graph or the Input shape requires is shown checked and LOCKED with the reason,
 * and Save writes the closed set — the dialog can never save what publish would refuse. A
 * consultation-sourced ASR step does not need the socket (its audio arrives on the consultation
 * session, Q6).
 *
 * TASK-1092 w6d — "Case note" add-ons: a switch for "Today's Recorded Facts" (on by default;
 * `graph.settings.noteAddons.recordedFacts`), written with the rest of the settings.
 *
 * TASK-1177 — "Fact ledger": whether consultations this workflow governs get a fact ledger (use
 * the tenant's setting, on, or off) and which agent extracts it (`graph.settings.factLedger`).
 *
 * The header (lane C2a) opens it; keep the props contract stable.
 */
import { useId, useState } from 'react';
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
  Label,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from '@arcaai/ui';
import { toast } from 'sonner';
import { IconLock } from '@tabler/icons-react';
import {
  WORKFLOW_SOURCES,
  type WorkflowConnection,
  type WorkflowContextSchemaSetting,
  type WorkflowFactLedgerMode,
  type WorkflowSource,
} from '@arcaai/workflow-contract';
import { useContextSchemaDefinition } from '@/shared/catalog';
import { DIALOG_SIZE_CLASS } from '@/shared/dialog/dialog-size';
import { SOURCE_COPY, connectionOptions, settingsDraftOf, toWorkflowSettings, withImpliedConnections, type SettingsDraft } from '../../lib/settings-model';
import { useComposerData } from '../canvas/use-composer-data';
import { ContextSchemaRefField } from '../inspector/context-schema-ref-field';

/** TASK-1177 — the built-in extractor's slug; choosing it writes nothing (the default). */
const BUILT_IN_EXTRACTOR = 'fact-ledger-extraction';

const FACT_LEDGER_MODE_COPY: ReadonlyArray<{ value: WorkflowFactLedgerMode; label: string; description: string }> = [
  {
    value: 'inherit',
    label: 'Use the tenant setting',
    description: 'The fact-ledger setting of this workflow’s agents decides (off on any of them wins), then the tenant’s (on unless an admin turned it off).',
  },
  { value: 'on', label: 'On', description: 'Every encounter gets a fact ledger; the note’s coverage is checked against it.' },
  {
    value: 'off',
    label: 'Off',
    description:
      'No ledger at encounter stop, no coverage check and no recorded-facts list in the note. A long note that does not fit may still build one internally; it is never shown.',
  },
];

/** TASK-1183 — the workflow's citations opinion; same three values as the fact ledger. */
const CITATIONS_MODE_COPY: ReadonlyArray<{ value: WorkflowFactLedgerMode; label: string; description: string }> = [
  { value: 'inherit', label: 'Use the agent or tenant setting', description: 'The setting of this workflow’s agents decides (off on any of them wins), then the tenant’s (on unless an admin turned it off).' },
  { value: 'on', label: 'On', description: 'The stored note keeps its source citations.' },
  { value: 'off', label: 'Off', description: 'Citations are removed when the note is stored; the checks still run on the cited draft.' },
];

export interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  readOnly?: boolean;
}

/** `{ contextSchemaId, versionNumber? } | { inline }` (the trigger field's shape) → the settings shape. */
function toContextSchemaSetting(value: unknown): WorkflowContextSchemaSetting | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const object = value as Record<string, unknown>;
  if (typeof object.contextSchemaId === 'string' && object.contextSchemaId.length > 0) {
    return { contextSchemaId: object.contextSchemaId, versionNumber: typeof object.versionNumber === 'number' ? object.versionNumber : null };
  }
  if (object.inline !== null && typeof object.inline === 'object' && !Array.isArray(object.inline)) return { inline: object.inline as Record<string, unknown> };
  return undefined;
}

/** The settings shape → the trigger field's (`versionNumber: null` = follow latest = absent). */
function toFieldConfig(setting: WorkflowContextSchemaSetting | undefined): Record<string, unknown> {
  if (!setting) return { contextSchema: {} };
  if ('inline' in setting) return { contextSchema: { inline: setting.inline } };
  return { contextSchema: { contextSchemaId: setting.contextSchemaId, ...(setting.versionNumber !== null ? { versionNumber: setting.versionNumber } : {}) } };
}

export function SettingsDialog({ open, onOpenChange, readOnly }: SettingsDialogProps) {
  const composer = useComposerData();
  const uid = useId();
  // The author's edits; `null` = untouched, so the dialog shows the graph's current settings even
  // when they change underneath it (a hydrate, an undo) before the first edit.
  const [edited, setEdited] = useState<SettingsDraft | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setEdited(null);
  }

  const nodes = composer?.nodes ?? [];
  const current = settingsDraftOf(nodes, composer?.settings);
  const draft = edited ?? current;
  const reference = draft.contextSchema && 'contextSchemaId' in draft.contextSchema ? draft.contextSchema : null;
  const definition = useContextSchemaDefinition(reference?.contextSchemaId ?? null, reference?.versionNumber ?? null);
  const ctx = {
    agents: composer?.agents ?? {},
    contextSchemaDefinition: draft.contextSchema && 'inline' in draft.contextSchema ? undefined : (definition.definition ?? undefined),
  };
  const options = connectionOptions(draft, nodes, ctx);
  const update = (next: Partial<SettingsDraft>) => setEdited({ ...draft, ...next });

  const toggleConnection = (value: WorkflowConnection, checked: boolean) =>
    update({ connections: checked ? [...draft.connections, value] : draft.connections.filter((name) => name !== value) });
  const toggleSource = (value: WorkflowSource, checked: boolean) => update({ sources: checked ? [...draft.sources, value] : draft.sources.filter((name) => name !== value) });

  const save = () => {
    if (!composer || readOnly) return;
    try {
      composer.storeApi.getState().setSettings(toWorkflowSettings(withImpliedConnections(draft, nodes, ctx)));
    } catch {
      // Stay open: the author's edits are still in the dialog.
      toast.error('Could not save the workflow settings.');
      return;
    }
    toast.success('Workflow settings saved — they are written with the graph on the next Save.');
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={`${DIALOG_SIZE_CLASS.lg}`}>
        <DialogHeader className="shrink-0">
          <DialogTitle>Workflow settings</DialogTitle>
          <DialogDescription>How callers reach this workflow, what starts it, what its case note carries, and the shape of its input. Saved with the graph and frozen when you publish.</DialogDescription>
        </DialogHeader>
        {/* Focusable so it scrolls by keyboard when every control is disabled (a published version) — WCAG 2.1.1. */}
        <div tabIndex={0} aria-label="Workflow settings" className="focus-visible:ring-ring flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto rounded-md pr-1 outline-none focus-visible:ring-2">
          <FieldSet disabled={readOnly}>
            <FieldLegend>Connections</FieldLegend>
            <FieldDescription>Ways a developer’s app can call this workflow. Some are required by what the workflow does — those are locked on, with the reason.</FieldDescription>
            <ul className="flex flex-col gap-3">
              {options.map((option) => {
                const id = `${uid}-connection-${option.value}`;
                return (
                  <li key={option.value} className="flex items-start gap-3">
                    <Checkbox
                      id={id}
                      checked={option.checked}
                      disabled={readOnly || option.locked}
                      aria-describedby={`${id}-description`}
                      onCheckedChange={(checked) => toggleConnection(option.value, checked === true)}
                    />
                    <div className="flex flex-col gap-0.5">
                      <Label htmlFor={id} className="flex items-center gap-1">
                        {option.label}
                        {option.locked ? <IconLock aria-hidden="true" className="text-muted-foreground size-3.5" /> : null}
                      </Label>
                      <span id={`${id}-description`} className="text-muted-foreground text-xs">
                        {option.description}
                        {option.lockReason ? <span className="text-foreground mt-0.5 block">Required: {option.lockReason}</span> : null}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </FieldSet>

          <FieldSet disabled={readOnly}>
            <FieldLegend>Sources</FieldLegend>
            <FieldDescription>What starts this workflow on the platform, besides the connections above.</FieldDescription>
            <ul className="flex flex-col gap-3">
              {WORKFLOW_SOURCES.map((value) => {
                const id = `${uid}-source-${value}`;
                return (
                  <li key={value} className="flex items-start gap-3">
                    <Checkbox id={id} checked={draft.sources.includes(value)} disabled={readOnly} aria-describedby={`${id}-description`} onCheckedChange={(checked) => toggleSource(value, checked === true)} />
                    <div className="flex flex-col gap-0.5">
                      <Label htmlFor={id}>{SOURCE_COPY[value].label}</Label>
                      <span id={`${id}-description`} className="text-muted-foreground text-xs">
                        {SOURCE_COPY[value].description}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </FieldSet>

          {/* TASK-1092 w6d — case-note add-ons: platform blocks that are not Document-template sections. */}
          <FieldSet disabled={readOnly}>
            <FieldLegend>Case note</FieldLegend>
            <FieldDescription>Platform additions to the note this workflow writes. They are not sections of its Document template.</FieldDescription>
            <div className="flex items-start gap-3">
              <Switch
                id={`${uid}-addon-recorded-facts`}
                checked={draft.recordedFacts !== false}
                disabled={readOnly}
                aria-describedby={`${uid}-addon-recorded-facts-description`}
                onCheckedChange={(checked) => update({ recordedFacts: checked })}
              />
              <div className="flex flex-col gap-0.5">
                <Label htmlFor={`${uid}-addon-recorded-facts`}>{"Add 'Today's Recorded Facts' to the case note"}</Label>
                <span id={`${uid}-addon-recorded-facts-description`} className="text-muted-foreground text-xs">
                  Appends a code-built list of the visit’s vitals, allergies and medications after the template’s sections. Turned off, nothing
                  else in the note changes — those facts still go into the template’s own sections.
                </span>
              </div>
            </div>
          </FieldSet>

          {/* TASK-1177 — the workflow's fact-ledger opinion. */}
          <FieldSet disabled={readOnly}>
            <FieldLegend>Fact ledger</FieldLegend>
            <FieldDescription>The cited clinical facts extracted from each encounter. They check the case note’s coverage and shorten long multi-encounter notes.</FieldDescription>
            <RadioGroup
              value={draft.factLedgerMode ?? 'inherit'}
              onValueChange={(next) => update({ factLedgerMode: next as WorkflowFactLedgerMode })}
              disabled={readOnly}
              name={`${uid}-fact-ledger-mode`}
              aria-label="Fact ledger for this workflow"
            >
              {FACT_LEDGER_MODE_COPY.map((option) => (
                <Field key={option.value} orientation="horizontal" className="items-start">
                  <RadioGroupItem value={option.value} id={`${uid}-fact-ledger-${option.value}`} aria-describedby={`${uid}-fact-ledger-${option.value}-description`} />
                  <div className="flex flex-col gap-0.5">
                    <FieldLabel htmlFor={`${uid}-fact-ledger-${option.value}`}>{option.label}</FieldLabel>
                    <span id={`${uid}-fact-ledger-${option.value}-description`} className="text-muted-foreground text-xs">
                      {option.description}
                    </span>
                  </div>
                </Field>
              ))}
            </RadioGroup>
            <Field>
              <FieldLabel htmlFor={`${uid}-fact-ledger-agent`}>Extractor agent</FieldLabel>
              <Select value={draft.factLedgerAgentSlug ?? BUILT_IN_EXTRACTOR} onValueChange={(next) => update({ factLedgerAgentSlug: next === BUILT_IN_EXTRACTOR ? null : next })} disabled={readOnly}>
                <SelectTrigger id={`${uid}-fact-ledger-agent`} className="w-full" aria-describedby={`${uid}-fact-ledger-agent-description`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={BUILT_IN_EXTRACTOR}>Built-in fact-ledger extraction</SelectItem>
                  {(composer?.agentOptions ?? [])
                    .filter((agent) => agent.task === 'TEXT_GENERATION' && agent.slug !== BUILT_IN_EXTRACTOR)
                    .map((agent) => (
                      <SelectItem key={agent.slug} value={agent.slug}>
                        {agent.name}
                      </SelectItem>
                    ))}
                  {draft.factLedgerAgentSlug && !(composer?.agentOptions ?? []).some((agent) => agent.slug === draft.factLedgerAgentSlug) ? (
                    <SelectItem value={draft.factLedgerAgentSlug}>{draft.factLedgerAgentSlug} — not in this tenant</SelectItem>
                  ) : null}
                </SelectContent>
              </Select>
              <FieldDescription id={`${uid}-fact-ledger-agent-description`}>A text-generation agent that returns the cited facts as JSON. Publishing checks that it exists in this tenant.</FieldDescription>
            </Field>
          </FieldSet>

          {/* TASK-1183 (issue #104) — the workflow's inline-citations opinion. */}
          <FieldSet disabled={readOnly}>
            <FieldLegend>Source citations</FieldLegend>
            <FieldDescription>References such as [S9 E1] that tie each line of the case note to the transcript.</FieldDescription>
            <RadioGroup
              value={draft.citationsMode ?? 'inherit'}
              onValueChange={(next) => update({ citationsMode: next as WorkflowFactLedgerMode })}
              disabled={readOnly}
              name={`${uid}-citations-mode`}
              aria-label="Source citations for this workflow"
            >
              {CITATIONS_MODE_COPY.map((option) => (
                <Field key={option.value} orientation="horizontal" className="items-start">
                  <RadioGroupItem value={option.value} id={`${uid}-citations-${option.value}`} aria-describedby={`${uid}-citations-${option.value}-description`} />
                  <div className="flex flex-col gap-0.5">
                    <FieldLabel htmlFor={`${uid}-citations-${option.value}`}>{option.label}</FieldLabel>
                    <span id={`${uid}-citations-${option.value}-description`} className="text-muted-foreground text-xs">
                      {option.description}
                    </span>
                  </div>
                </Field>
              ))}
            </RadioGroup>
          </FieldSet>

          <section aria-labelledby={`${uid}-shape`} className="flex flex-col gap-2">
            <h3 id={`${uid}-shape`} className="text-sm font-medium">
              Input shape
            </h3>
            <ContextSchemaRefField
              idPrefix={`${uid}-settings`}
              config={toFieldConfig(draft.contextSchema)}
              onConfigChange={(next) => {
                const setting = toContextSchemaSetting(next.contextSchema);
                const { contextSchema: _previous, ...rest } = draft;
                setEdited(setting ? { ...rest, contextSchema: setting } : rest);
              }}
              disabled={readOnly}
            />
          </section>
        </div>
        <DialogFooter className="shrink-0">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {readOnly ? 'Close' : 'Cancel'}
          </Button>
          {!readOnly ? (
            <Button type="button" onClick={save} disabled={!composer}>
              Save settings
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
