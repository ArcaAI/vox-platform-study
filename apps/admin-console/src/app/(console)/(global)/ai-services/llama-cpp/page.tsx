import { LlamaCppGate } from '@/features/inference-engines/components/llama-cpp-gate';

/**
 * `/ai-services/llama-cpp` → `/ai-providers/llama-cpp`, but only while an engine of type `llama-cpp`
 * is registered (TASK-1188 Phase 2, OD-7: the console shows registered engines only). With none
 * registered it renders a "not registered" state, and the route has no rail entry.
 *
 * TASK-1166 (owner decision D-1): providers are one list with one detail page, so the per-engine
 * screen is gone; the detail route resolves the legacy engine id to that engine's provider row.
 * Per `13-nextjs-apps.md` this stub stands for ONE release.
 * DELETE THIS FILE in the release after the one that ships TASK-1166 (TASK-1166 follow-up).
 */
export default function LlamaCppRedirectPage() {
  return <LlamaCppGate />;
}
