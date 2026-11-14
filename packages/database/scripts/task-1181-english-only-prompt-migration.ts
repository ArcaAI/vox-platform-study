/**
 * TASK-1181 F1 — carry the English-only prompt wording to tenant CLONES that never edited it, and
 * to the seeded AUTHORED rows of an existing database.
 *
 * WHY
 * ---
 * The seed edit reaches the SYSTEM reference set and tenants created from now on. A tenant already
 * provisioned holds its own CLONE of two SYSTEM templates (content is cloned, `00-project-context.md`),
 * and reference-set re-sync is missing-only (`tenant-reference-set.service.ts`), so it never updates an
 * existing PromptVersion. This script adds the new wording to the clones that still hold the OLD seeded
 * text byte for byte, and lists every clone it leaves alone.
 *
 * TARGETS (clones are found by `PromptTemplate.sourceTemplateId`)
 * ---------------------------------------------------------------
 *   - General Medicine consultation summary  (SYSTEM 71000000-0000-0000-0004-000000000004)
 *   - Output language policy                 (SYSTEM 71000000-0000-0000-0004-000000000003)
 *
 * AUTHORED ROWS (found by id, `authoredTemplateIds`)
 * --------------------------------------------------
 * The seed AUTHORS the same texts on rows that are not clones: the SYSTEM and Global copies of both
 * templates, and ArcaAI's own policy. On a fresh database the seed writes them with the new text at
 * v1. An existing database has no safe reseed (the seed upserts v1 in place and overwrites runtime
 * edits elsewhere), so those rows get the same guarded v2 as a clone. This includes the SYSTEM tier,
 * which is a platform-admin act. New tenants are unaffected by SYSTEM moving to v2: `cloneFromSystem`
 * copies the approved snapshot as the clone's v1, and the agent clone re-pins to it.
 * The OLD and NEW texts come from `seed/1181-english-only-wording.ts` and the seed bodies themselves,
 * so the seed and this script cannot drift.
 *
 * WHAT IT DOES TO ONE CLONE (decision in `decideClone`, pure)
 * -----------------------------------------------------------
 *   latest PromptVersion == NEW text                       -> ALREADY-DONE (nothing written)
 *   latest PromptVersion == OLD text, and the approved
 *     pointer is the latest version (or template not
 *     APPROVED)                                            -> ADD: PromptVersion max+1 with the NEW text;
 *                                                               template.content / currentVersionNumber
 *                                                               follow; approvedVersionNumber follows when
 *                                                               it pointed at the old latest
 *   anything else                                          -> SKIP: "tenant-edited" (or approved pointer
 *                                                               differs), listed with tenant and template
 * Resolution serves `approvedVersionNumber`, so an APPROVED clone starts serving the new text at once.
 * A published AGENT still serves the text frozen into its `compiledConfig`; it needs a republish.
 *
 * SAFETY
 * ------
 *   - DRY RUN IS THE DEFAULT. Nothing is written unless `--apply` is passed.
 *   - `--apply` writes one transaction per tenant, each guarded by the template's `_version` and
 *     `currentVersionNumber` (a concurrent edit makes that tenant fail and roll back, others go on).
 *   - Idempotent: a second run finds only ALREADY-DONE and SKIP rows.
 *   - Prints ids, versions and lengths only; never prompt content.
 *
 * USAGE
 * -----
 *   # 1. dry run (default)
 *   NODE_ENV=development pnpm --filter @arcaai/database exec tsx scripts/task-1181-english-only-prompt-migration.ts
 *   # 2. one tenant
 *   ... tsx scripts/task-1181-english-only-prompt-migration.ts --tenant <tenantId>
 *   # 3. apply, after the dry-run output has been reviewed AND the owner said yes
 *   ... tsx scripts/task-1181-english-only-prompt-migration.ts --apply
 *
 * Exit codes: 0 success (or nothing to do) · 1 runtime error / a tenant failed · 2 bad invocation.
 */
import {
  GENERAL_MEDICINE_SUMMARY_CONTENT,
  GLOBAL_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID,
  SYSTEM_GENERAL_MEDICINE_SUMMARY_TEMPLATE_ID,
  TEMPLATE_IDS,
} from '../src/prisma/db_main/seed/07-prompt-template';
import {
  ARCAAI_OUTPUT_LANGUAGE_POLICY_CONTENT,
  ARCAAI_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID,
} from '../src/prisma/db_main/seed/07b-arcaai-clinical-templates';
import { SYSTEM_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID, SYSTEM_USER_ID } from '../src/prisma/db_main/seed/00-constants';
import { toOldGeneralMedicineContent, toOldPolicyContent } from '../src/prisma/db_main/seed/1181-english-only-wording';

export interface MigrationTarget {
  label: string;
  /** The SYSTEM template the clones name in `sourceTemplateId`. */
  systemTemplateId: string;
  /** Seeded rows that carry this text but are not clones of the SYSTEM row (SYSTEM itself included). */
  authoredTemplateIds: string[];
  oldText: string;
  newText: string;
}

export const MIGRATION_TARGETS: MigrationTarget[] = [
  {
    label: 'General Medicine consultation summary',
    systemTemplateId: SYSTEM_GENERAL_MEDICINE_SUMMARY_TEMPLATE_ID,
    authoredTemplateIds: [SYSTEM_GENERAL_MEDICINE_SUMMARY_TEMPLATE_ID, TEMPLATE_IDS.GENERAL_MEDICINE_CONSULTATION_SUMMARY],
    oldText: toOldGeneralMedicineContent(GENERAL_MEDICINE_SUMMARY_CONTENT),
    newText: GENERAL_MEDICINE_SUMMARY_CONTENT,
  },
  {
    label: 'Output language policy',
    systemTemplateId: SYSTEM_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID,
    authoredTemplateIds: [
      SYSTEM_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID,
      GLOBAL_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID,
      ARCAAI_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID,
    ],
    oldText: toOldPolicyContent(ARCAAI_OUTPUT_LANGUAGE_POLICY_CONTENT),
    newText: ARCAAI_OUTPUT_LANGUAGE_POLICY_CONTENT,
  },
];

export type CloneDecision =
  | { action: 'add'; bumpApproved: boolean }
  | { action: 'already-done' }
  | { action: 'skip'; reason: 'tenant-edited' | 'approved-differs-from-latest' };

export interface CloneState {
  latestContent: string;
  latestVersionNumber: number;
  status: string | null;
  approvedVersionNumber: number | null;
}

/** Pure decision: what to do with one tenant clone. */
export function decideClone(state: CloneState, oldText: string, newText: string): CloneDecision {
  if (state.latestContent === newText) return { action: 'already-done' };
  if (state.latestContent !== oldText) return { action: 'skip', reason: 'tenant-edited' };
  if (state.status !== 'APPROVED') return { action: 'add', bumpApproved: false };
  if (state.approvedVersionNumber === state.latestVersionNumber) return { action: 'add', bumpApproved: true };
  return { action: 'skip', reason: 'approved-differs-from-latest' };
}

/** The rows one target looks at: every clone of the SYSTEM row, plus the seeded authored rows. */
export function candidateWhere(target: MigrationTarget, tenantId: string | null) {
  return {
    OR: [{ sourceTemplateId: target.systemTemplateId }, { id: { in: target.authoredTemplateIds } }],
    resourceStatus: { not: 'DELETED' as const },
    ...(tenantId ? { tenantId } : {}),
  };
}

interface Options {
  apply: boolean;
  tenantId: string | null;
}

export function parseArgs(argv: string[]): Options {
  const opts: Options = { apply: false, tenantId: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--apply') {
      opts.apply = true;
    } else if (arg === '--tenant') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error('--tenant requires a tenant id');
      opts.tenantId = value;
      i += 1;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return opts;
}

interface PlannedAdd {
  templateId: string;
  tenantId: string;
  label: string;
  authored: boolean;
  expectedRowVersion: number;
  latestVersionNumber: number;
  bumpApproved: boolean;
  newText: string;
  variables: unknown;
}

async function main() {
  let opts: Options;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error((err as Error).message);
    console.error('usage: task-1181-english-only-prompt-migration.ts [--tenant <tenantId>] [--apply]');
    process.exit(2);
  }
  // eslint-disable-next-line no-restricted-imports -- scripts/** allow-list: maintenance task must see every tenant's rows
  const { getPlatformAdminPrismaClient_Unscoped } = await import('../src/client');
  const prisma = getPlatformAdminPrismaClient_Unscoped();

  console.log('===== TASK-1181 F1 — English-only prompt wording, tenant clones + seeded authored rows =====');
  console.log(`mode   : ${opts.apply ? 'APPLY' : 'DRY RUN (default — no writes)'}`);
  console.log(`tenant : ${opts.tenantId ?? 'ALL'}`);

  const tenants = await prisma.tenant.findMany({ select: { id: true, name: true } });
  const tenantName = new Map(tenants.map((t) => [t.id, t.name] as const));
  const plan: PlannedAdd[] = [];
  const counts = { add: 0, 'already-done': 0, skip: 0 };

  for (const target of MIGRATION_TARGETS) {
    const clones = await prisma.promptTemplate.findMany({
      where: candidateWhere(target, opts.tenantId),
      orderBy: [{ tenantId: 'asc' }, { id: 'asc' }],
      select: { id: true, tenantId: true, status: true, approvedVersionNumber: true, version: true },
    });
    console.log(`\n----- ${target.label}: ${clones.length} row(s) (clones of SYSTEM ${target.systemTemplateId} + seeded authored rows) -----`);
    for (const clone of clones) {
      const latest = await prisma.promptVersion.findFirst({
        where: { promptTemplateId: clone.id },
        orderBy: { versionNumber: 'desc' },
        select: { versionNumber: true, content: true, variables: true },
      });
      const authored = target.authoredTemplateIds.includes(clone.id);
      const who = `${tenantName.get(clone.tenantId) ?? '?'} (${clone.tenantId}) ${authored ? 'authored' : 'clone'} ${clone.id}`;
      if (!latest) {
        counts.skip += 1;
        console.log(`  [SKIP        ] ${who}: no PromptVersion rows`);
        continue;
      }
      const decision = decideClone(
        {
          latestContent: latest.content,
          latestVersionNumber: latest.versionNumber,
          status: clone.status,
          approvedVersionNumber: clone.approvedVersionNumber,
        },
        target.oldText,
        target.newText,
      );
      if (decision.action === 'add') {
        counts.add += 1;
        console.log(
          `  [ADD         ] ${who}: v${latest.versionNumber} (${latest.content.length} chars) -> v${latest.versionNumber + 1} (${target.newText.length} chars)${decision.bumpApproved ? ', approved pointer follows' : ''}`,
        );
        plan.push({
          templateId: clone.id,
          tenantId: clone.tenantId,
          label: target.label,
          authored,
          expectedRowVersion: clone.version,
          latestVersionNumber: latest.versionNumber,
          bumpApproved: decision.bumpApproved,
          newText: target.newText,
          variables: latest.variables,
        });
      } else if (decision.action === 'already-done') {
        counts['already-done'] += 1;
        console.log(`  [ALREADY-DONE] ${who}: v${latest.versionNumber} already carries the new wording`);
      } else {
        counts.skip += 1;
        console.log(`  [SKIP        ] ${who}: ${decision.reason} (latest v${latest.versionNumber}, ${latest.content.length} chars)`);
      }
    }
  }

  console.log(
    `\nsummary: ${counts.add} to add, ${counts['already-done']} already done, ${counts.skip} skipped (tenant-edited or unmatched; left alone)`,
  );
  if (plan.length === 0) {
    console.log('Nothing to do.');
    await prisma.$disconnect();
    return;
  }
  if (!opts.apply) {
    console.log(`DRY RUN — no rows were modified. Re-run with --apply to add ${plan.length} PromptVersion(s).`);
    await prisma.$disconnect();
    return;
  }

  // One transaction per tenant: either all of a tenant's clones move or none does.
  const byTenant = new Map<string, PlannedAdd[]>();
  for (const item of plan) byTenant.set(item.tenantId, [...(byTenant.get(item.tenantId) ?? []), item]);
  let failed = 0;
  for (const [tenantId, items] of byTenant) {
    try {
      await prisma.$transaction(async (tx) => {
        for (const item of items) {
          const nextVersion = item.latestVersionNumber + 1;
          await tx.promptVersion.create({
            data: {
              tenantId,
              promptTemplateId: item.templateId,
              versionNumber: nextVersion,
              content: item.newText,
              ...(item.variables != null ? { variables: item.variables as object } : {}),
              changeReason: item.authored
                ? 'TASK-1181 F1: English-only wording (guarded migration, seeded authored row)'
                : 'TASK-1181 F1: English-only wording (guarded clone migration)',
              changedBy: SYSTEM_USER_ID,
            },
          });
          const moved = await tx.promptTemplate.updateMany({
            where: { id: item.templateId, version: item.expectedRowVersion, currentVersionNumber: item.latestVersionNumber },
            data: {
              content: item.newText,
              currentVersionNumber: nextVersion,
              ...(item.bumpApproved ? { approvedVersionNumber: nextVersion } : {}),
              version: { increment: 1 },
              updatedBy: SYSTEM_USER_ID,
            },
          });
          if (moved.count !== 1) throw new Error(`template ${item.templateId} changed since the dry-run read (OCC)`);
        }
      });
      console.log(`APPLIED tenant ${tenantName.get(tenantId) ?? '?'} (${tenantId}): ${items.length} template(s)`);
    } catch (err) {
      failed += 1;
      console.error(`FAILED  tenant ${tenantId}: ${(err as Error).message} (rolled back)`);
    }
  }
  await prisma.$disconnect();
  if (failed > 0) process.exit(1);
}

// Main-module guard so unit tests can import the pure helpers without running (as the sibling scripts).
const invokedDirectly = typeof process.argv[1] === 'string' && /task-1181-english-only-prompt-migration/.test(process.argv[1]);
if (invokedDirectly) {
  main().catch((err) => {
    console.error('TASK-1181 ENGLISH-ONLY PROMPT MIGRATION FAILED:', err);
    process.exit(1);
  });
}
