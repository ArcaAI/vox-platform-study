import Link from 'next/link';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { cx } from '@/shared/cx';

interface Step {
  title: string;
  detail: string;
  done: boolean;
  /** `null` while the step before it is not done. */
  action: { href: string; label: string } | null;
  blockedBy: number | null;
}

/** First-run setup: register a provider, register models, set task defaults (n of 3). */
export function SetupChecklist({ done }: { done: [boolean, boolean, boolean] }) {
  const list: Step[] = [
    {
      title: 'Register a provider',
      detail: 'Connect a self-hosted server (Ollama, LM Studio, HOPE vLLM, HOPE llama.cpp or any OpenAI-compatible server) or a cloud vendor account. HOPE tests it and lists the models it serves.',
      done: done[0],
      action: { href: '/ai-providers', label: 'Register provider' },
      blockedBy: null,
    },
    {
      title: 'Register models',
      detail: 'Choose which of the provider’s models to offer. A registered model is built-in for all tenants, unless you limit it to chosen plans.',
      done: done[1],
      action: done[0] ? { href: '/ai-models', label: 'Open Model registry' } : null,
      blockedBy: 1,
    },
    {
      title: 'Set task defaults',
      detail: 'Pick a model for Text generation, Speech-to-text and Text-to-speech. Tenants use these when they have no default of their own.',
      done: done[2],
      action: done[1] ? { href: '/task-defaults', label: 'Open Task defaults' } : null,
      blockedBy: 2,
    },
  ];
  const count = done.filter(Boolean).length;
  return (
    <section aria-label="Set up AI for your tenants" className="bg-card flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium">Set up AI for your tenants</h2>
        <span className="text-muted-foreground text-sm">{count} of 3 done</span>
      </div>
      <div aria-hidden className="bg-muted h-1.5 overflow-hidden rounded-full">
        <div className="bg-primary h-full" style={{ width: `${(count / 3) * 100}%` }} />
      </div>
      <ol className="flex flex-col divide-y">
        {list.map((step, index) => (
          <li key={step.title} className="flex flex-wrap items-start justify-between gap-3 py-3">
            <div className="flex min-w-0 flex-1 gap-3">
              <span className={cx('flex size-6 shrink-0 items-center justify-center rounded-full border text-xs', step.done && 'bg-primary text-primary-foreground')}>{index + 1}</span>
              <div className="flex flex-col gap-0.5">
                <span className="text-sm font-medium">
                  {step.title}
                  {step.done ? <span className="text-muted-foreground ml-2 text-xs font-normal">Done</span> : null}
                </span>
                <span className="text-muted-foreground text-sm">{step.detail}</span>
                {!step.action && step.blockedBy ? <span className="text-muted-foreground text-xs">Available after step {step.blockedBy}</span> : null}
              </div>
            </div>
            {step.action ? (
              <Button asChild variant={step.done ? 'outline' : index === 0 || list[index - 1]?.done ? 'default' : 'outline'}>
                <Link href={step.action.href}>{step.action.label}</Link>
              </Button>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
