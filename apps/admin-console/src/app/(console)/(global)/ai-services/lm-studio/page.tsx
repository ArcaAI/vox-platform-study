import { redirect } from 'next/navigation';

/**
 * `/ai-services/lm-studio` → `/ai-providers/lm-studio`.
 *
 * TASK-1166 (owner decision D-1): providers are one list with one detail page, so the per-engine
 * screen is gone. The detail route resolves the legacy engine id to that engine's provider row
 * (`findProviderGroup`); runtime controls live on its Runtime tab. Bookmarks land there rather
 * than 404.
 *
 * Per `13-nextjs-apps.md` this stub stands for ONE release.
 * DELETE THIS FILE in the release after the one that ships TASK-1166 (TASK-1166 follow-up).
 */
export default function LmStudioRedirectPage() {
  redirect('/ai-providers/lm-studio');
}
