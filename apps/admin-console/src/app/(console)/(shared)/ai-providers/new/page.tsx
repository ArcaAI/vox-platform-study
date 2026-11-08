import type { Metadata } from 'next';
import { NewProviderScreen } from '@/features/ai-providers/components/new-provider-screen';

export const metadata: Metadata = { title: 'Register provider' };

/** Register provider (platform) or Add endpoint (tenant) — one wizard route, chosen by the session's scope. */
export default function NewProviderPage() {
  return <NewProviderScreen />;
}
