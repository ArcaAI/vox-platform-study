import { Separator } from '@arcaai/ui/components/shadcn/separator';
import { SidebarTrigger } from '@arcaai/ui/components/shadcn/sidebar';
import type { SafeSession } from '@/shared/auth/hooks';
import { CommandPalette } from '@/shared/layout/command-palette';
import { TenantSwitcher } from '@/shared/layout/tenant-switcher';
import { ThemeToggle } from '@/shared/layout/theme-toggle';
import { UserMenu } from '@/shared/layout/user-menu';
import { Breadcrumbs } from '@/shared/navigation/breadcrumbs';

export function SiteHeader({ session }: { session: SafeSession }) {
  return (
    <header className="flex min-h-14 shrink-0 items-center gap-2 border-b pt-[env(safe-area-inset-top)] pr-[max(1rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))]">
      {/* AC-4/AC-7: the one control that opens the off-canvas navigation below
          `md` and collapses it to the rail above — named for what it does, not
          "Toggle Sidebar". The reference system's equivalent has no accessible
          name at all (its 4.1.2 failure); do not regress this to an icon. */}
      <SidebarTrigger className="-ml-1" aria-label="Toggle navigation" />
      <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-4" />
      <div className="min-w-0 overflow-hidden [&_ol]:flex-nowrap [&_li]:shrink-0 [&_li:last-child]:shrink [&_li:last-child]:truncate">
        <Breadcrumbs />
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <CommandPalette />
        {/* Below `sm` both live in UserMenu (TASK-1141 OD-4); `contents` keeps desktop layout identical. */}
        {session.isElevated ? (
          <div className="hidden sm:contents">
            <TenantSwitcher session={session} />
          </div>
        ) : null}
        <div className="hidden sm:contents">
          <ThemeToggle />
        </div>
        <UserMenu session={session} />
      </div>
    </header>
  );
}
