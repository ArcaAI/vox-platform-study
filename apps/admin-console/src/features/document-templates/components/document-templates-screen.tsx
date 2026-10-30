'use client';

/**
 * Document Templates screen (tier 30-49) — the tenant's catalog of clinical
 * document SHAPES. Owns exactly one resource: `DocumentTemplate`.
 *
 * Tenant-scoped: elevated sessions must pick a working tenant before any query
 * mounts; tenant admins are pinned and pass straight through
 * (`WorkingTenantGate`).
 */

import { parseAsStringLiteral, useQueryState } from 'nuqs';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { StatusFooter } from '@/shared/page/status-footer';
import { WorkingTenantGate } from '@/shared/tenant-scope/working-tenant-gate';
import { AssignmentsTab } from './assignments/assignments-tab';
import { DocumentTemplatesList } from './document-templates-list';

const VIEWS = ['catalog', 'assignments'] as const;

function DocumentTemplatesScreenBody() {
  const [view, setView] = useQueryState('view', parseAsStringLiteral(VIEWS).withDefault('catalog'));
  return (
    <Tabs value={view} onValueChange={(next) => void setView(next as (typeof VIEWS)[number])} className="flex min-h-0 flex-1 flex-col">
      <ScreenTemplate
        header={<PageHeader title="Document Templates" meta={<span>clinical document shapes for this tenant</span>} />}
        tabs={
          <TabsList variant="line">
            <TabsTrigger value="catalog">Catalog</TabsTrigger>
            <TabsTrigger value="assignments">Assignments</TabsTrigger>
          </TabsList>
        }
        footer={
          <StatusFooter
            start={<span>Up to date</span>}
            end={
              <span aria-hidden className="font-mono">
                {view === 'assignments' ? 'GET /admin/document-template-assignments' : 'GET /admin/document-templates'}
              </span>
            }
          />
        }
      >
        <TabsContent value="catalog">
          <DocumentTemplatesList />
        </TabsContent>
        <TabsContent value="assignments">
          <AssignmentsTab />
        </TabsContent>
      </ScreenTemplate>
    </Tabs>
  );
}

export function DocumentTemplatesScreen() {
  return (
    <WorkingTenantGate
      title="Document Templates"
      meta={
        <span aria-hidden className="text-muted-foreground font-mono text-xs">
          GET /admin/document-templates
        </span>
      }
      description="Document templates are administered per tenant. Pick a working tenant from the switcher in the top bar to load its catalog."
    >
      <DocumentTemplatesScreenBody />
    </WorkingTenantGate>
  );
}
