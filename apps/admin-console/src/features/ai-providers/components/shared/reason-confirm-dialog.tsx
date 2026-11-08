'use client';

import { useId, useState, type ReactNode } from 'react';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@arcaai/ui/components/shadcn/alert-dialog';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { GOVERNANCE_REASON_MAX, GOVERNANCE_REASON_MIN } from '../../api/provider-plane';

export interface ReasonConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** One line under the title: what the target is ("Tenant endpoint · Kayal Health Network"). */
  subtitle: ReactNode;
  /** Shown as an "Acting on: <tenant>" badge when the action runs on another tenant's endpoint. */
  actingOn?: string;
  /** Heading of the impact block ("What stops", "What is removed", "What happens"). */
  impactTitle?: string;
  /** The impact, in numbers. One list item per fact. Omit for an edit that has no impact block. */
  impact?: ReactNode[];
  /** Form fields an edit asks for, shown above the reason. */
  children?: ReactNode;
  /** `false` for a platform-tier action that records no reason (a built-in provider): the field is not shown. */
  requireReason?: boolean;
  /** Extra condition the caller's fields must meet before the confirm arms. */
  canConfirm?: boolean;
  /** A line under the impact list ("Nothing is deleted. Resume any time."). */
  impactNote?: ReactNode;
  /** Help under the reason field ("Recorded in the audit log."). */
  reasonHelp?: ReactNode;
  /** Who is notified, shown as a "Notified" line (tenant endpoint actions only). */
  notified?: ReactNode;
  /** The exact text the person must type to arm a destructive action. */
  typeToConfirm?: string;
  confirmLabel: string;
  /** The visible reason the confirm button is disabled ("Enter a reason to suspend"). */
  disabledHint: string;
  destructive?: boolean;
  pending?: boolean;
  onConfirm: (reason: string) => void;
}

/**
 * The confirm every governed provider action uses (D-2): the impact in numbers, a REQUIRED reason
 * (the gateway's 10–500 characters), an optional typed name for a delete, and who is notified. The
 * confirm button stays disabled until the reason (and the typed name) are entered, with that reason
 * shown beside it (rule 11 §5).
 */
export function ReasonConfirmDialog({
  open,
  onOpenChange,
  title,
  subtitle,
  actingOn,
  impactTitle,
  impact,
  impactNote,
  children,
  requireReason = true,
  canConfirm = true,
  reasonHelp,
  notified,
  typeToConfirm,
  confirmLabel,
  disabledHint,
  destructive = false,
  pending = false,
  onConfirm,
}: ReasonConfirmDialogProps) {
  const reasonId = useId();
  const confirmId = useId();
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');

  const trimmed = reason.trim();
  const reasonOk = !requireReason || (trimmed.length >= GOVERNANCE_REASON_MIN && trimmed.length <= GOVERNANCE_REASON_MAX);
  const typedOk = typeToConfirm === undefined || typed === typeToConfirm;
  const armed = reasonOk && typedOk && canConfirm && !pending;
  const reasonTooShort = trimmed.length > 0 && trimmed.length < GOVERNANCE_REASON_MIN;

  function change(next: boolean) {
    if (!next) {
      setReason('');
      setTyped('');
    }
    onOpenChange(next);
  }

  return (
    <AlertDialog open={open} onOpenChange={change}>
      <AlertDialogContent className="sm:max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{subtitle}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto">
          {actingOn ? (
            <Badge variant="default" className="w-fit">
              Acting on: {actingOn}
            </Badge>
          ) : null}
          {impact && impact.length > 0 ? (
            <div className="bg-muted/50 flex flex-col gap-2 rounded-md p-3 text-sm">
            <p className="font-medium">{impactTitle}</p>
            <ul className="list-disc space-y-1 pl-5">
              {impact.map((item, index) => (
                <li key={index}>{item}</li>
              ))}
            </ul>
            {impactNote ? <p className="text-muted-foreground text-xs">{impactNote}</p> : null}
          </div>
          ) : null}
          {children}
          {requireReason ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={reasonId}>Reason (required)</Label>
            <Textarea
              id={reasonId}
              value={reason}
              maxLength={GOVERNANCE_REASON_MAX}
              aria-invalid={reasonTooShort || undefined}
              aria-describedby={`${reasonId}-help`}
              onChange={(event) => setReason(event.target.value)}
              className="min-h-20 resize-none"
            />
            <p id={`${reasonId}-help`} className={reasonTooShort ? 'text-destructive text-sm' : 'text-muted-foreground text-xs'}>
              {reasonTooShort ? `Write at least ${GOVERNANCE_REASON_MIN} characters.` : reasonHelp}
            </p>
          </div>
          ) : null}
          {typeToConfirm !== undefined ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={confirmId}>
                Type <span className="font-mono">{typeToConfirm}</span> to confirm
              </Label>
              <Input id={confirmId} value={typed} autoComplete="off" onChange={(event) => setTyped(event.target.value)} />
            </div>
          ) : null}
          {notified ? (
            <p className="flex items-center gap-2 text-xs">
              <Badge variant="outline">Notified</Badge>
              <span>{notified}</span>
            </p>
          ) : null}
        </div>
        <AlertDialogFooter className="items-center gap-2 sm:justify-between">
          <span className="text-muted-foreground text-xs" aria-live="polite">
            {armed ? '' : disabledHint}
          </span>
          <div className="flex gap-2">
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button variant={destructive ? 'destructive' : 'default'} disabled={!armed} onClick={() => onConfirm(trimmed)}>
              {pending ? <Spinner /> : null}
              {confirmLabel}
            </Button>
          </div>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
