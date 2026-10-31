'use client';

import { useState } from 'react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card, CardContent } from '@arcaai/ui/components/shadcn/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { DetailDrawer } from '@/shared/detail/detail-drawer';
import type { useDnaSettings, useMyDepartments, useMyRedactionRules, useMyReports, useMyStyle } from '../api';
import { DnaErasureCard } from './dna-erasure-card';
import { DnaRedactionCard } from './dna-redaction-card';
import { DnaSettingsCard } from './dna-settings-card';
import { ProfileScopeCard } from './profile-scope-card';

/**
 * Board 50.4 — settings, redaction rules, profile scope, opt-out and erasure
 * collapse into ONE "Privacy & data" card whose Manage button opens a
 * `DetailDrawer` with a tab per concern. Every control inside is the
 * pre-existing card, unchanged.
 */
export function PrivacyDataCard({
  settings,
  myStyle,
  redaction,
  departments,
  reports,
  profileDepartmentId,
  onProfileDepartmentChange,
  gated,
  onGate,
}: {
  settings: ReturnType<typeof useDnaSettings>;
  myStyle: ReturnType<typeof useMyStyle>;
  redaction: ReturnType<typeof useMyRedactionRules>;
  departments: ReturnType<typeof useMyDepartments>;
  reports: ReturnType<typeof useMyReports>;
  profileDepartmentId: string;
  onProfileDepartmentChange: (id: string) => void;
  gated: boolean;
  onGate: () => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Card size="sm">
        <CardContent className="flex items-center gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h2 className="text-sm leading-none font-medium">Privacy &amp; data</h2>
            <p className="text-muted-foreground text-xs">Opt-out, redaction rules, profile scope and erasure of your style data.</p>
          </div>
          <Button variant="outline" onClick={() => setOpen(true)}>
            Manage
          </Button>
        </CardContent>
      </Card>
      <Tabs defaultValue="settings">
        <DetailDrawer
          open={open}
          onOpenChange={setOpen}
          title="Privacy & data"
          size="lg"
          tabs={
            <TabsList variant="line">
              <TabsTrigger value="settings">Settings</TabsTrigger>
              <TabsTrigger value="redaction">Redaction</TabsTrigger>
              <TabsTrigger value="scope">Profile scope</TabsTrigger>
              <TabsTrigger value="erase">Erase</TabsTrigger>
            </TabsList>
          }
        >
          <TabsContent value="settings">
            <DnaSettingsCard settings={settings} gated={gated} onGate={onGate} />
          </TabsContent>
          <TabsContent value="redaction">
            <DnaRedactionCard myStyle={myStyle} redaction={redaction} settings={settings} gated={gated} />
          </TabsContent>
          <TabsContent value="scope">
            <ProfileScopeCard departments={departments} value={profileDepartmentId} onChange={onProfileDepartmentChange} disabled={gated} />
          </TabsContent>
          <TabsContent value="erase">
            <DnaErasureCard reports={reports} settings={settings} gated={gated} onGate={onGate} />
          </TabsContent>
        </DetailDrawer>
      </Tabs>
    </>
  );
}
