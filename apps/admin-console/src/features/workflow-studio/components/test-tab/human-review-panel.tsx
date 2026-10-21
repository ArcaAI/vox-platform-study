'use client';

/**
 * TASK-1080 F-01 — "Waiting for review". A test run that reaches a `core.humanReview` step waits
 * durably for a person; before this panel the Test tab showed the step as running until it timed
 * out, and nothing on the console could release it. Each parked review is read through the
 * workflow run API (`GET workflows/:slug/runs/:runId/reviews/:nodeId`, polled until settled) and
 * decided there (`POST …/decide`). The reviewer is the signed-in admin — stamped by the gateway,
 * never sent from here. A review is decided ONCE; the run resumes on its own clock.
 */
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { IconUserCheck } from '@tabler/icons-react';
import { Button, CodeEditor, Skeleton, validateJson } from '@arcaai/ui';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { GatewayError } from '@/shared/api';
import type { RunView } from '@/shared/sandbox/api/run-fold';
import { useDecideRunReview, useRunReview, type ReviewDecisionBody } from '../../api/run-actions';
import { Panel } from './panel';

const REVIEW_NODE_TYPE = 'core.humanReview';

export interface WaitingReview {
  nodeId: string;
  label: string;
  instructions: string | null;
  allowEdit: boolean;
}

/** The Human-review steps the run has started and not finished: the ones a person may be holding up. */
export function waitingReviews(
  nodes: ReadonlyArray<{ id: string; type: string; config: Record<string, unknown> }>,
  view: RunView,
  labelOf: (nodeId: string) => string,
): WaitingReview[] {
  if (view.status !== 'RUNNING') return [];
  return nodes
    .filter((node) => node.type === REVIEW_NODE_TYPE && view.nodes[node.id]?.status === 'running')
    .map((node) => ({
      nodeId: node.id,
      label: labelOf(node.id),
      instructions: typeof node.config.instructions === 'string' && node.config.instructions.trim() ? node.config.instructions : null,
      allowEdit: node.config.allowEdit === true,
    }));
}

/** Plain-language copy for a refused read or decision — never a raw status code. */
function reviewProblem(cause: unknown, action: 'read' | 'decide'): string {
  if (cause instanceof GatewayError) {
    if (cause.status === 404) {
      return action === 'read'
        ? 'This review cannot be reached through the workflow run API — it may be turned off for this tenant (Feature availability), or the run has moved on.'
        : 'This review is no longer waiting — it was decided, timed out, or the run moved on.';
    }
    if (cause.status === 503 || cause.status === 502 || cause.status === 504) {
      return action === 'read'
        ? 'The workflow engine could not be reached, so the review state is unknown. Try again in a moment.'
        : 'The workflow engine could not be reached — nothing was recorded. Try again in a moment.';
    }
    if (cause.status === 400) return `The decision was refused: ${cause.message}`;
    return cause.message;
  }
  return action === 'read' ? 'The review could not be read.' : 'The decision could not be sent.';
}

function ReviewCard({ slug, runId, review }: { slug: string; runId: string; review: WaitingReview }) {
  const query = useRunReview(slug, runId, review.nodeId);
  const decide = useDecideRunReview();
  const [comment, setComment] = useState('');
  const [edited, setEdited] = useState('');
  const commentId = useId();
  const editedProblem = review.allowEdit && edited.trim() ? (validateJson(edited).ok ? null : 'The edited output must be valid JSON.') : null;

  async function send(decision: ReviewDecisionBody['decision']) {
    const body: ReviewDecisionBody = { decision };
    if (comment.trim()) body.comment = comment.trim();
    if (review.allowEdit && edited.trim()) {
      const parsed = JSON.parse(edited) as unknown;
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        toast.error('The edited output must be a JSON object.');
        return;
      }
      body.editedPayload = parsed as Record<string, unknown>;
    }
    try {
      await decide.mutateAsync({ slug, runId, nodeId: review.nodeId, body });
      toast.success(decision === 'approved' ? `Approved “${review.label}” — the run continues.` : `Rejected “${review.label}” — the run continues down its rejected path.`);
    } catch (cause) {
      toast.error(reviewProblem(cause, 'decide'));
    }
  }

  let body;
  if (query.isLoading) {
    body = (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-8 w-40" />
      </div>
    );
  } else if (query.error) {
    body = (
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-muted-foreground text-sm">{reviewProblem(query.error, 'read')}</p>
        <Button type="button" size="sm" variant="outline" onClick={() => void query.refetch()}>
          Try again
        </Button>
      </div>
    );
  } else if (query.data?.decided) {
    body = <p className="text-sm">{query.data.decision === 'approved' ? 'Approved' : query.data.decision === 'rejected' ? 'Rejected' : 'Settled'} — the run continues.</p>;
  } else if (!query.data?.exists) {
    body = <p className="text-muted-foreground text-sm">The step is opening the review — it appears here as soon as it is waiting.</p>;
  } else {
    const pending = decide.isPending;
    body = (
      <div className="flex flex-col gap-3">
        {review.instructions ? <p className="text-sm whitespace-pre-wrap">{review.instructions}</p> : null}
        {typeof query.data.escalations === 'number' && query.data.escalations > 0 ? (
          <p className="text-muted-foreground text-xs">Escalated {query.data.escalations} time{query.data.escalations === 1 ? '' : 's'}.</p>
        ) : null}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={commentId}>Comment (optional)</Label>
          <Textarea id={commentId} value={comment} onChange={(event) => setComment(event.target.value)} rows={2} disabled={pending} />
        </div>
        {review.allowEdit ? (
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">Edited output (optional)</span>
            <p className="text-muted-foreground text-xs">This step allows the reviewer to correct its output. Leave empty to keep it as is.</p>
            <CodeEditor value={edited} onChange={setEdited} language="json" aria-label="Edited output (JSON, optional)" className="h-32" />
            {editedProblem ? <p className="text-destructive text-sm">{editedProblem}</p> : null}
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" onClick={() => void send('approved')} disabled={pending || editedProblem !== null}>
            {pending ? <Spinner /> : null}
            Approve
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => void send('rejected')} disabled={pending || editedProblem !== null}>
            Reject
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      <h3 className="text-sm font-medium">{review.label}</h3>
      {body}
    </div>
  );
}

export function HumanReviewPanel({ slug, runId, reviews }: { slug: string; runId: string; reviews: readonly WaitingReview[] }) {
  if (reviews.length === 0) return null;
  return (
    <Panel
      title={
        <>
          <IconUserCheck aria-hidden className="size-4" />
          Waiting for review
        </>
      }
    >
      <p className="text-muted-foreground text-sm" role="status">
        The run is paused on {reviews.length === 1 ? 'a review step' : `${reviews.length} review steps`}. Decide here to let it continue — your
        decision is recorded under your name.
      </p>
      {reviews.map((review) => (
        <ReviewCard key={review.nodeId} slug={slug} runId={runId} review={review} />
      ))}
    </Panel>
  );
}
