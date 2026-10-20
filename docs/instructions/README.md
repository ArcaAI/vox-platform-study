# HOPE instructions

These guides are the coordinated entry point for implementing HOPE, running it locally,
and using its admin console. They describe the source tree reviewed on **2026-10-19**,
starting at commit `624a952ae`. They are source-reviewed instructions, not a claim that
every integration has been exercised against a running environment.

| Guide                                                                 | Audience                                                                           | What it covers                                                                                                                                                           |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Implementation and development](./implementation-and-development.md) | Application, SDK, frontend, Python, database and integration developers; reviewers | Complete workspace inventory, ownership, DDD, schema and migrations, protocols, SDK integration, configuration, security, UI, testing and delivery standards             |
| [Local development](./local-development.md)                           | Developers setting up or operating a workstation                                   | Preconditions, configuration, dependency installation, infrastructure, database bootstrap, services and workers, readiness, isolated tests, troubleshooting and shutdown |
| [Admin-console user guide](./admin-console-user-guide.md)             | Clinicians, tenant administrators and platform administrators                      | Sign-in and scope, everyday tasks, content authoring, clinical workflows, identities, tenant administration, platform operations and the navigation reference            |

## Read in the order that matches your job

- **New developer:** local development → implementation and development → the console
  guide's tenant onboarding workflow. This connects the code to the configuration that
  makes a real consultation work.
- **Contributor changing a feature:** implementation and development → the affected
  package's README and source → local development's relevant verification workflow.
- **Tenant administrator:** admin-console user guide. Give your integrator the SDK and
  API sections of implementation and development and the
  [client integration guide](../guides/client-integration-guide.md).
- **Platform administrator:** admin-console user guide's platform sections. Cluster
  deployment and disaster recovery remain operational runbooks, not workstation setup.

## Shared vocabulary and boundaries

All three guides use the same meanings:

| Term                 | Meaning                                                                                                                                                     |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gateway              | `apps/api`, the NestJS entry point; development origin `http://localhost:8868`, REST prefix `/api/v1`                                                       |
| Console              | `apps/admin-console`, the Next.js application; development origin `http://localhost:5176`                                                                   |
| Working tenant       | The customer tenant a platform administrator has explicitly selected for tenant-scoped administration                                                       |
| SYSTEM               | Reserved tenant `00000000-0000-0000-0000-000000000000`; the platform configuration tier and reference-content owner                                         |
| Global               | Reserved customer/playground tenant `50000000-0000-0000-0000-000000000000`; never a runtime fallback tier                                                   |
| Configuration        | Tenant opinion → SYSTEM on absence, subject to entitlements and platform-only ownership; an explicit provider disable is a veto                             |
| Content              | Agents, prompts, workflows and context schemas cloned from the reference set and then tenant-owned; runtime content resolution does not fall back to SYSTEM |
| Publish              | Make a particular content version available to subsequent consumers; publishing and assigning are separate operations                                       |
| Agent / workflow     | A task-specific published capability / a published graph coordinating capabilities; neither means a hardcoded provider call                                 |
| Capture / processing | Consultation lifecycle and background processing are separate state dimensions; stopped capture does not prove background work is complete                  |
| Development data     | The workstation database managed through schema push; it is distinct from a ledger-backed migration test database                                           |
| Test data            | Disposable isolated infrastructure and `.env.test`; reset commands are destructive even though ports differ from development                                |

The platform-hidden DNA analyst is a narrowly allow-listed exception to the general
content rule. See the developer guide before introducing any similar exception. A console
feature being visible does not grant backend permission, make a provider available, or
change tenant entitlements.

## Authority and how to resolve disagreements

1. The user's current direction and applicable `AGENTS.md` instructions govern the task.
2. [Project rules](../../.claude/rules/README.md) specify the repository's intended standards.
3. Current manifests, scripts, source contracts, schema and route implementations establish
   what is executable today. Check these before copying an older command or example.
4. These guides consolidate those sources. Explicitly identified limitations are part of
   the instructions; they must not be silently turned into supported workflows.
5. Architecture and operational documents provide deeper context. Historical tickets and
   research do not override current implementation or owner decisions.

When implementation differs from a required standard, report the gap. Do not describe
unimplemented enforcement as present, or adopt a source-code defect as the new standard.
“Gold standard” in the developer guide means the repository's required engineering target;
it is not an independent certification or an external compliance assessment.

Useful deeper references:

- [Architecture](../architecture/overview.md) and
  [data and domain model](../architecture/data-and-domain-model.md).
- [Existing detailed development patterns](../development-patterns-and-standards.md).
- [Scripts](../../scripts/README.md), [tests](../../tests/README.md) and
  [local infrastructure](../../infrastructure/README.md).
- [Infrastructure boundary](../../infrastructure/README.md): cluster manifests belong
  to the separate `hope-v2-deployment` repository. There is no `deployment/` directory
  in the reviewed source tree, despite older notes referring to it.
- [API documentation pipeline](../operations/api-documentation.md) and
  [release runbook](../operations/release-runbook.md).

## Keeping the guides aligned

Treat documentation changes as part of the feature, not a later task. Review these
dependencies whenever code changes:

| Change                                               | Update together                                                                                          |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Workspace added, removed or renamed                  | Developer inventory, local prerequisites/start commands, this index if shared vocabulary changes         |
| Package scripts, runtime engines or ports            | Developer verification commands and local setup/start/test instructions                                  |
| Schema, tenant scope or migration tooling            | Developer persistence rules and local database workflow                                                  |
| Authentication, credential scope or protocol         | Developer API/SDK integration and console identity/setup procedures                                      |
| Agent, prompt, workflow or context-schema lifecycle  | Developer content/versioning contracts and console authoring/publish/assignment instructions             |
| Console route, label, audience or feature gate       | User guide procedures and navigation appendix; local smoke checks if the entry point changes             |
| Config ownership, entitlement or provider resolution | All guides' prerequisites and configuration explanations                                                 |
| New Python service or shared Python package          | Developer inventory, lockfile coverage, local launcher/setup coverage and explicit verification commands |

Before accepting a documentation update:

1. Resolve every relative file link and anchor from the document's directory.
2. Check every named script against the applicable `package.json`, and read scripts that
   mutate infrastructure or data. Existence of an alias alone does not establish safety.
3. Compare the developer inventory with workspace manifests and the console reference
   with `src/shared/navigation/nav-config.ts` and actual route pages, including redirects.
4. Confirm tenant/platform distinctions and feature limits agree across the guides.
5. Keep secrets, access tokens, real patient data and workstation-specific credentials out
   of examples. Use placeholders and describe where an authorized user obtains the value.
6. Record whether verification was static or performed on a running stack. A successful
   documentation check is not an end-to-end application test.

`pnpm docs:check` currently checks constants in `docs/guides`, not this directory. Run it
when changing those integration guides, but also validate these instructions directly;
passing that command alone does not verify this instruction set.
