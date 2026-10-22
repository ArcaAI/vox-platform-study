'use client';

/**
 * TASK-890 §3.8/§3.9/§3.10 — the agent publish dialog. Confirms the same short "activate"
 * decision `PublishDialog` (workflow-studio) does — publish freezes the version, so it is an
 * effectively-irreversible action per rule 11 §5 — and, once published, hands the developer what
 * they need to integrate. Features never import each other (rule 13), so this is its own small
 * copy of the confirm shape rather than an import of the Studio's.
 *
 * TASK-965 — the integration view is the console-shared `IntegrationPanel` (`@/shared/versioning`),
 * which the drawer's Integration tab ALSO renders for every published version, so this dialog is
 * no longer the only place the endpoint and snippet can be seen.
 */
import { useState } from 'react';
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, FieldContent, FieldDescription, FieldLabel, Spinner, Switch } from '@arcaai/ui';
import { IntegrationPanel } from '@/shared/versioning';
import type { Agent } from '../api';
import { agentChangeSummary } from '../lib/change-summary';

export interface AgentPublishDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (activate: boolean) => void;
  confirming?: boolean;
  /** The DRAFT/VALIDATED row about to be published. */
  agent: Agent;
  /** Set once the publish call has succeeded — switches the dialog to the integration view. */
  published: Agent | null;
  /** TASK-1080 C1 #33 — the LIVE version, to say what publishing changes (absent: first publish). */
  activeAgent?: Agent | null;
  /** TASK-1080 C1 #33 — "Test the draft first": closes the dialog and opens the Test tab. */
  onOpenTest?: () => void;
}

/** TASK-1094 — one frame for both steps (rule 11 §3 large dialog): only the body scrolls, the footer never moves. */
const PUBLISH_DIALOG_FRAME = 'flex h-[70vh] flex-col sm:max-w-[70vw]';

export function AgentPublishDialog({ open, onOpenChange, onConfirm, confirming, agent, published, activeAgent, onOpenTest }: AgentPublishDialogProps) {
  const [activate, setActivate] = useState(true);
  // TASK-965 WS-1 (AG-6) — the switch is a per-open decision, never remembered across opens: the
  // component stays mounted for the drawer's lifetime, so a single "off" used to make every later
  // publish default to inactive. Adjusted during render on the open transition (the compiler lint
  // forbids `setState` inside an effect body).
  const [seenOpen, setSeenOpen] = useState(open);
  if (open !== seenOpen) {
    setSeenOpen(open);
    if (open) setActivate(true);
  }

  if (published) {
    return (
      // TASK-971 lane C — the published step now hosts a four-tab panel, so it takes rule 11 §3's
      // "Large dialog (multi-tab, editor)" shape: a fixed 70vh/70vw flex column whose BODY is the
      // only thing that scrolls. The confirm step below stays a short dialog, because it still is
      // one.
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className={PUBLISH_DIALOG_FRAME}>
          <DialogHeader className="shrink-0">
            <DialogTitle>{published.name} is published</DialogTitle>
            <DialogDescription>
              {published.isActive ? 'This version is active. Here is how your developers reach it.' : 'This version is frozen and can be activated later.'}
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <IntegrationPanel
              kind="agent"
              slug={published.slug}
              task={published.task}
              versionNumber={published.versionNumber}
              isActive={published.isActive}
              inputSchema={published.inputSchema}
              /* TASK-971 FU-1 — the instruction's `trigger.*` bindings, which `inputSchema` never
                 declares and the invocation still requires. TASK-991 wave 2: it also carries the
                 publish-stamped `requiredVariables`, which is where the panel reads the prompt
                 placeholders from — so this one prop covers both. */
              compiledConfig={published.compiledConfig}
            />
          </div>
          <DialogFooter className="shrink-0">
            <Button type="button" onClick={() => onOpenChange(false)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    // TASK-1094 — the confirm step uses the SAME fixed frame as the published step, so on success the
    // footer does not jump: "Done" lands exactly where "Publish" was, never on a different control.
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={PUBLISH_DIALOG_FRAME}>
        <DialogHeader className="shrink-0">
          <DialogTitle>Publish {agent.name}?</DialogTitle>
          <DialogDescription>Publishing compiles and freezes this version — it can no longer be edited. Further changes create a new version.</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
          <PublishChanges agent={agent} activeAgent={activeAgent ?? null} onOpenTest={onOpenTest} />
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="agent-publish-activate">Make this the active version</FieldLabel>
              <FieldDescription>New invocations resolve this version immediately, demoting the current active version.</FieldDescription>
            </FieldContent>
            <Switch id="agent-publish-activate" checked={activate} onCheckedChange={setActivate} />
          </Field>
        </div>
        <DialogFooter className="shrink-0">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={confirming}>
            Cancel
          </Button>
          <Button type="button" onClick={() => onConfirm(activate)} disabled={confirming}>
            {confirming ? <Spinner /> : null}
            Publish
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** TASK-1080 C1 #33 — what this publish changes against the live version, and a way to test first. */
function PublishChanges({ agent, activeAgent, onOpenTest }: { agent: Agent; activeAgent: Agent | null; onOpenTest?: () => void }) {
  const changes = activeAgent ? agentChangeSummary(activeAgent, agent) : null;
  return (
    <section aria-labelledby="agent-publish-changes" className="flex flex-col gap-2 rounded-md border p-3 text-sm">
      <h3 id="agent-publish-changes" className="font-medium">
        {activeAgent ? `Changes from live v${activeAgent.versionNumber}` : 'First published version'}
      </h3>
      {changes === null ? (
        <p className="text-muted-foreground text-xs">Nothing is live for this agent yet, so there is nothing to compare against.</p>
      ) : changes.length === 0 ? (
        <p className="text-muted-foreground text-xs">No configuration differs from the live version.</p>
      ) : (
        <ul className="list-disc pl-5 text-xs">
          {changes.map((change) => (
            <li key={change}>{change}</li>
          ))}
        </ul>
      )}
      {onOpenTest ? (
        <Button type="button" variant="link" className="h-auto self-start p-0 text-xs" onClick={onOpenTest}>
          Test the draft before publishing
        </Button>
      ) : null}
    </section>
  );
}
