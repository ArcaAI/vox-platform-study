import { redirect } from 'next/navigation';

/**
 * `/ai-services` is retired (TASK-1168 OD-9, AC-15). HOPE's own services are a group on Providers ›
 * Built-in with a page each, and the Instructions panel is a tab of Agentic policy. Old links land on
 * the new home of the tab they named:
 *
 * - no tab (or `readiness`) → `/ai-providers` (Built-in)
 * - `guardrail` / `nlp` → that HOPE service's page
 * - `instructions` → `/agentic-policy?tab=instructions`
 *
 * `/ai-services/mlflow` and the per-engine redirects below this folder stay.
 * Per `13-nextjs-apps.md` this stub stands for ONE release. DELETE THIS FILE in the release after the
 * one that ships TASK-1168.
 */
export default async function AiServicesRedirectPage({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }): Promise<never> {
  const { tab } = await searchParams;
  if (tab === 'guardrail' || tab === 'nlp') redirect(`/ai-providers/hope/${tab}`);
  if (tab === 'instructions') redirect('/agentic-policy?tab=instructions');
  redirect('/ai-providers');
}
