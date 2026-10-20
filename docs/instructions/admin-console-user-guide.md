# HOPE Admin Console User Guide

This guide explains how to use the HOPE console to administer an organization, prepare AI documentation workflows, run the clinical playgrounds, and inspect results. It covers the console screens present in the repository reviewed on 19 October 2026. Available menus and actions depend on your permissions, organization, plan, deployment, and enabled console features.

For installation, service startup, and local troubleshooting, use [Local Development](local-development.md). For architecture, development conventions, and integration implementation, use [Implementation and Development](implementation-and-development.md). Those tasks are separate from the everyday console procedures here.

## 1. Know which account and organization you are using

A **tenant** is an organization with its own users, departments, consultations, and authored configuration content.
A **tenant administrator** works within that organization.
A **platform administrator** has the `SUPER_ADMIN` role and can administer the platform and select a tenant to work on.
A clinician or another narrowly permissioned account sees only permitted administration screens, plus the authenticated playgrounds.
A custom role can grant a different set of screens from the examples in this guide.
The server checks permissions for each action, even when a screen is visible.

**Platform scope** and **working tenant** are different contexts.
A platform administrator selects **Working tenant** in the top bar before opening most tenant data screens.
The **Acting on:** badge identifies the selected organization.
Always read this badge before changing users, published content, consultations, or tenant configuration.
Use **Working tenant → Clear selection** to return to platform scope.
Tenant administrators remain bound to their own tenant and do not use the cross-tenant selector.
Impersonating a user changes the effective account and its available permissions; selecting a working tenant does not impersonate a user.

Platform defaults are held in a reserved SYSTEM tier.
An organization's own supported configuration takes precedence over an inherited platform default.
The tenant named **Global** is a customer playground organization; its name does not mean “all tenants.”
Do not select Global expecting to edit platform defaults.
Agents, prompts, context schemas, and workflow definitions are tenant-owned authored content.
A new organization can receive reference content, but later tenant edits are not a live view of another tenant's content.

## 2. Sign in, recover access, and sign out

Open the console address supplied by your deployment administrator.
For local development, the console is normally available on port `5176`; use the companion local guide for the actual startup and address.

### Sign in with a password

1. Enter **Username**.
2. Enter **Password**. Use the eye control if you need to check what you entered.
3. Enter **Tenant key or ID (optional for super admins)** for your organization. Obtain this value from your administrator; it is not your display name.
4. Select **Sign in**.
5. If the console reports an expired password, read the notice and select **Continue**. The current Account page provides preferences, so use the password-reset flow or your administrator to update a password if no password-change control is available.
6. If a saved destination was supplied, the console returns there; otherwise follow the available navigation.

### Sign in with your organization's identity provider

1. Under **Sign in with your organization**, enter your organizational email.
2. Select **Continue**.
3. Complete the organization's identity-provider sign-in.
4. Return to the console through the provider's redirect.

An administrator must configure your organization's identity provider first.
A successful email submission does not itself establish a session.

### Reset a forgotten password

1. Select **Forgot password?** on the sign-in screen.
2. Enter the account email and select **Send reset link**.
3. Check your email and follow the provided link.
4. Enter **New password** and **Confirm new password**.
5. Select **Reset password**, then **Sign in** after confirmation.

The console deliberately uses a generic email confirmation; it does not reveal whether an account exists.
An incomplete reset link cannot be used. Use the complete emailed link.
If **Your session expired** appears, sign in again to return to your destination.

### Register an organization, where enabled

The direct `/register` page collects **Email**, **Password**, **Tenant name**, and optional **Display name**.
Submit **Create account**, then follow the verification email.
This is a new-organization registration flow, not a way to join an existing organization's roster.
If self-service registration is disabled, contact the deployment administrator.
A generic “check your email” message does not prove that registration completed; verification does.

### Sign out

Open **Account menu** in the top bar and select **Log out**.
Sign out before another person uses the same browser session.

## 3. Navigate and understand common controls

The rail groups screens into **Overview**, **Tenancy**, **Platform Ops**, **AI Platform**, **Knowledge & Agents**, **Clinical**, **Workflow & Harness**, **Identity & Access**, and **Playground**.
A domain appears only when at least one of its screens is available to you.
Selecting a domain opens its first available screen.
Use the domain's individual entries for the remaining screens.
The user menu contains **Account**, and, where permitted, **Developer** and **Call an agent or workflow**.
Those personal and integration entries are not in the domain rail.

Tables commonly provide search, filters, column controls, paging, refresh, and a row detail drawer.
Use the controls actually shown: some catalogs intentionally have no search or sorting.
Filters can be part of the page address; clear them before concluding that records are missing.
**No records yet** and **No records match** mean different things.
If a table reports an error, use **Retry** or **Refresh** after resolving the cause.
An empty chart is not proof that the underlying service is unavailable.

A **Select a working tenant** screen asks a platform administrator to choose the organization before tenant queries run.
A missing menu may indicate permissions or a console feature switch.
MLflow, Agentic policy, and the Workflow & Harness domain are additionally controlled by **Feature availability**. Tools & MCP is currently parked and locked off in the console regardless of the backend feature setting.
Opening a disabled feature's address directly does not bypass the feature switch.
An unavailable record may also belong to a different tenant; do not assume the address is broken.

Many saves protect against simultaneous edits.
If the console says a record changed since you loaded it, reload it, compare your intended changes, and submit again.
Do not repeatedly submit an old form expecting it to overwrite another person's work.
Administrative confirmation requirements can include a reason, evidence, acknowledgment, or typed text.
Read the specific action's confirmation and complete the fields shown by your deployment.

## 4. Prepare a new organization

A useful onboarding order is tenant details → departments → users and access → consent → providers and models → context and document definitions → agents → workflows → assignments → a test consultation.
Not every tenant needs custom content in every step; review the reference content already supplied.

### Create a tenant — platform administrators

1. Open **Tenancy → Tenants** and select **New tenant**.
2. Enter the organization **Name**, optional **Key**, and **Description**.
3. Continue through the wizard and choose the available administrator/user setup path.
4. For a new administrator, supply the requested email, username, and password; for an existing user, use the picker.
5. Review and complete creation.
6. Open the new tenant's detail and verify its plan, status, key, and administrator arrangements.
7. Select it as the working tenant before administering its tenant-scoped screens.

The tenant key is used at sign-in and by integrations; distribute it to the intended organization.
Do not put credentials in the tenant description or tags.

### Review a tenant

Open a tenant row to inspect **Overview**, **Usage**, **Configs**, **Tags**, and **Frontend config**.
Use **Change plan** only after reviewing the target plan and the effect on quotas or available capabilities.
Lifecycle actions have their own confirmation dialogs; read their effects before disabling or deleting an organization.
**Frontend config** is an advanced JSON surface for supported client configuration; coordinate changes with the client owner.
For your own organization's details and allowance summary, open **Tenancy → Tenant profile**.
This profile includes organization identity, status, key, plan, quantity limits, monthly meters, and applicable warnings.

### Define departments

1. Open **Tenancy → Departments**.
2. Create a department with the fields shown by the form.
3. Choose a stable **Code** that matches the identifier your integrating system will send.
4. Review the hierarchy when departments have parents.
5. Open the department's members panel to add or remove membership.
6. Review its prompt configuration when a department needs a distinct instruction selection.
7. Configure agent and workflow assignments in their dedicated authoring screens.

A department's readable name and integration code serve different purposes.
Coordinate a code change with your integrator before using it in production.
Department membership, a user's primary department, and the department selected for a consultation are separate settings.

## 5. Manage people and permissions

### Create and maintain users

1. Open **Identity & Access → Users → New user**.
2. Enter **Username**, **Password**, and the optional details requested by the form.
3. Choose **Role** and **Department** where appropriate.
4. Supply **Email** and **External ID** if required by your organization or identity directory.
5. Use **Non-human user** only for the intended user type; this does not issue a platform service-account client secret.
6. Create the user, then open its detail.
7. Review **Profile**, **Roles**, **Departments**, **Settings**, and **Security**.

In **Profile**, maintain first name, last name, email, phone, and **Staff ID**.
The staff identifier used for clinical matching is distinct from the directory/SSO **External ID**.
Ensure the staff ID matches your clinical roster and is not ambiguously duplicated.
Use **Roles** to assign or remove a role and **Departments** to assign membership and primary department.
Removing an assignment removes its access effect immediately.
User **Settings** edits stored preferences; use only values your consuming application supports.
**Security** exposes that user's voice profiles, API-key information, and password-related controls.

Use row actions for the available enable, disable, reset, delete, or impersonation operations.
Bulk actions operate on selected users; verify the selection before enabling, disabling, or deleting.
User export distinguishes selected rows from all available rows.
A reset secret is a credential: copy it only into the approved handover channel.

### Impersonate for support

Use the impersonation action only when it is present and you are authorized to act as that user.
A platform administrator can support accounts across tenants; a tenant administrator's scope remains their own tenant.
While impersonating, read the visible impersonation indicator and check the effective user's menus.
Use the end-impersonation control before returning to administration as yourself.
Operations in playgrounds run as the effective identity; they are not merely a preview of somebody else's screen.

### Maintain roles and policies

Open **Identity & Access → Roles** to inspect role assignments and the available role-management controls.
Open **Policies** to inspect or author permission policies with the policy form.
Grant the minimum actions and resource subjects needed by the account's work.
A menu may appear when any permitted action matches, while a particular write still requires additional authority.
Check the target tenant before assigning a role from a platform account.
After an access change, have the user refresh or sign in again if their session still shows old navigation.

### Configure organizational sign-in

1. Open **Identity & Access → Identity providers**.
2. Add or edit the organization's identity-provider configuration.
3. Supply the protocol and connection values obtained from the identity-provider owner.
4. Review domain matching, enabled state, and the fields exposed for that provider type.
5. Use the directory-sync panel where configured, and inspect its results.
6. Test organizational sign-in with an intended account before requiring it for everyone.

Do not invent issuer addresses, client identifiers, or secret references; obtain them from the identity-provider administrator.

### Allow the browser applications that use HOPE

1. Open **Identity & Access → Allowed origins**.
2. Add the complete browser **Origin**, such as `https://app.example.org`.
3. Provide a useful **Label** and optional **Description**.
4. Save, then test from that application's actual origin.
5. Edit or remove rows when applications move or are retired.

There is no fallback allow-list: an unregistered browser origin can be refused.
An origin is the protocol, host, and port, not a full page URL or path.
Tenant administrators manage their own exact-origin rows; wildcard and SYSTEM rules remain platform operations.

## 6. Record patient consent

1. Open **Clinical → Patient consent → Record patient consent**.
2. Enter the **Patient ID** used by the clinical system.
3. Select the **Purpose of use**.
4. Record **How was consent captured?** using the evidence reference requested by your organization.
5. Set **Expires (optional)** if the consent has an expiry.
6. Save and verify the grant in the register.

Consent records are tied to the tenant, patient identifier, and purpose.
A grant for one purpose does not imply a grant for every purpose.
To withdraw consent, open the grant's revoke action, record the withdrawal reason, and confirm.
Consultation Scribe can surface a missing-consent state and a **Record consent** action for permitted users.
Record real consent before proceeding; a UI control does not obtain the patient's consent on your behalf.

## 7. Configure AI providers and inspect models

### Set an organization's provider connection

1. Open **AI Platform → AI providers**.
2. Check whether you are editing the selected tenant or platform defaults.
3. Find the provider and open its credential/configuration controls.
4. Enter the supported endpoint, account/deployment details, or credential fields shown for that provider.
5. Enable the connection and save.
6. Review its associated model list and the **Used by** information.
7. Test with an agent or playground task that uses the connection.

An absent tenant connection can inherit the platform's connection.
An enabled tenant connection with its own credentials takes precedence.
Disabling the tenant's default connection vetoes that provider for that tenant, including the platform fallback.
Resetting to inheritance is different from disabling; read the reset dialog.
Named sibling connections allow separate accounts for a provider when offered by the screen.
A model has to refer to the intended sibling; adding a sibling does not automatically reroute every task.
Platform-managed inference services cannot be replaced by a tenant cloud account through this screen.
Credentials used to fetch model weights are separate from inference credentials.

### Use the AI model registry

Open **AI Platform → AI models**.
Tenant administrators receive the available read-only registry view.
Platform administrators receive management controls according to the registry access response.
Inspect a model's task, provider, source, languages, status, and serving details before choosing it for an agent.
A registered model is not necessarily loaded or ready on an engine.

Platform administrators can register models from **Hugging Face** or a **Local path** using the registration drawer.
Use the preview to verify the repository/path and model classification, then set its name, slug, task, and serving provider.
Track a resulting download in **Download jobs**.
The **MLflow** registration tab currently says **Not available yet**; do not treat it as a working registration flow.
**Loaded on engines** is discovery information, not a second registration editor.
The unregistered bucket-prefix inventory helps identify stored weights with no catalog row.
Edit model details and serving defaults in the model drawer.
Elect a **Platform default for tasks** only for the tasks that model supports.
Before unregistering, inspect **Referrers**; optional weight deletion and version purging have additional impact.

## 8. Define what consultations accept: Context Schemas

A context schema declares the material a consultation may receive, including structured encounter details, free text, audio, documents, and images.
It is different from the document template that defines the note returned to the user.

1. Open **Knowledge & Agents → Context Schemas** and create a schema.
2. Enter **Name**, **Slug**, and **Description**, and choose the available scope and department.
3. Open the schema's **Definition** tab.
4. Add a kind for each distinct item the client can send.
5. Set its **Key**, **Label**, **Primitive**, **Produced by**, **Required**, and **Description**.
6. Expand **Field roles** when fields should identify the clinician, department, visit type, or external reference.
7. Expand **Advanced** only when you need PHI classification, cardinality, lifecycle, field structure, accepted MIME types, size limits, or deprecation guidance.
8. Use **Try a sample payload** to test a representative value.
9. Review the declared output entries.
10. Save the draft and inspect the consumer-usage line before publishing.

Keep kind keys and field-role bindings consistent with the integrating application's payload.
A field role gives a field behavioral meaning; merely naming a field “department” does not substitute for its role binding.
Field structures use JSON Schema in the advanced editor; coordinate those details with your integrator.

### Publish and pin a context schema

Select **Publish** and read the impact summary.
A compatible addition may be immediately acceptable to current consumers.
Pinned consumers may refuse new kinds until they are republished against the new version.
Removing or renaming kinds can break existing integrations.
The dialog identifies affected consumers and requests an acknowledgment when needed.
Only continue after agreeing the impact with the owners of those consumers.
Open **Versions** to inspect the immutable published versions and **Pin** the version you intend to serve.
Published versions are retained; moving the pin is the rollback control.
**Follow latest** consumers follow the schema's pin; explicitly pinned consumers keep their chosen version.

## 9. Define the clinical note: Document Templates

1. Open **Knowledge & Agents → Document Templates**.
2. Create a template with **Name**, **Slug**, and **Description**.
3. In **Shape**, set the document title and global instruction.
4. Add sections in the intended order, or begin with the offered SOAP shape.
5. Give each section a stable **Key**, readable **Title**, **Form**, and **Instruction**.
6. Set **Required**, **Max characters**, descriptions, and structured fields where appropriate.
7. Review the complete note shape and provide a change reason where requested.
8. Publish a shape to create a serving version.
9. Use **Versions** and **Settings** to inspect version history, status, and the pinned version.
10. Bind the template to the appropriate workflow step or agent configuration where that task supports it.

A draft template with no published shape cannot be served.
The note shape determines sections; a prompt alone is not a substitute for the document contract.
Do not delete a template until you have checked the workflows and other content that refer to it.

## 10. Author instructions and agents

### Maintain reusable prompts

1. Open **Knowledge & Agents → Prompts**.
2. Create or edit a prompt template using the provided form.
3. Choose the prompt type and relevant task/visit information shown by the form.
4. Write the instruction and declare the variables it needs.
5. Save, inspect **Versions**, and compare versions when reviewing a change.
6. Use **Test run** with representative input before approval or production use.
7. Complete the available review/clinical approval workflow.
8. Bind an approved template to an agent, following approved content or pinning a version as required.

A saved draft and an approved instruction are different states.
Platform-only governance controls, where present, require an elevated account.
The retired Prompt Studio address redirects into the Agents governance surface; use the current navigation for everyday prompt management.

### Create an agent

1. Open **Knowledge & Agents → Agents** and create an agent.
2. Choose the task it performs, such as transcription, text generation, or speech output from the available task catalog.
3. Select a compatible registered model and inspect its provider.
4. Configure supported fallback models in the intended order.
5. Choose an instruction source: approved prompt template, inline system prompt, or composable fragments when offered.
6. Bind the context schema and prompt variables required by the task.
7. Review task-specific parameters and input/output schemas.
8. Save the draft and run validation.
9. Open **Test run**, supply the expected input and optional context/prompt values, and inspect the findings.
10. Publish and choose whether to activate the published version in the publish dialog.

Use **Overview** to review the effective model, prompt, context schema, parameters, and I/O.
Use **Draft** and **Versions** to distinguish work in progress from active content.
Use version controls to follow approved content or pin a particular version deliberately.
Use **Integration** for the contract and examples exposed for that agent.
Export a bundle to transfer authored content; use the import control for a compatible bundle.
Create a new draft/version to change published content rather than assuming a published version is freely editable.

### Assign agents

Open the agent's **Assignments** view.
Choose the intended department or the whole tenant and the task's supported selectors.
A department assignment takes precedence over a tenant assignment.
A missing tenant assignment does not cause runtime lookup of another tenant's agent.
Transcription assignments ignore tag selectors; use the department/tenant assignment for that task.
Record a reason when an assignment change requests one.
Platform service agents marked hidden are platform configuration; they are not tenant-callable business agents.

### Use Quick start

**Knowledge & Agents → Quick start** guides a supported schema → agent → workflow → assignment setup.
Start from a preset or an existing schema, choose the agent model and instruction source, then name the workflow and assignment.
Review the progress and created content before treating the setup as production-ready.
The screen can be visible with authority for only part of the process; a missing action permission can still stop its corresponding step.

## 11. Build, test, publish, and assign workflows

### Create or open a workflow

1. Open **Knowledge & Agents → Workflow Studio**.
2. Create a definition from the available palette, start from supplied content, or import a portable workflow bundle.
3. Enter a clear name and stable slug.
4. Open **Composer**.
5. Add steps from the node palette and connect their intended paths.
6. Select a node to edit **Config** in the inspector.
7. Bind agent steps to the intended agent/version and inspect the model, prompt, fallback, and document-template summary.
8. Connect inputs using the offered field picker or expression editor.
9. Inspect **Problems** and correct validation findings.
10. Save before publishing.

Use **Undo**, **Redo**, arrangement, and graph import/export controls for editing.
Graph JSON export and portable workflow-bundle export serve different transfer needs; read the control label.
**Workflow settings** holds definition settings separate from individual node fields.
Renaming the workflow does not require you to change its integration slug.
The pins rail shows version bindings that matter to reproducibility.

### Bind the trigger's context schema

Select the trigger node and choose its context schema.
Use **Follow latest** to follow the version pinned on the Context Schemas screen.
Use an explicit version pin only when the workflow should keep that exact contract.
Read the helper text: publishing a schema can affect follow-latest consumers without republishing the workflow.
Republish explicitly pinned workflows when adopting a newer schema version.

### Test the workflow

1. Open **Test**.
2. Enter task text and any other required input.
3. Attach supported files or use the microphone control when appropriate.
4. Supply additional JSON only when the workflow expects it.
5. Start the test run.
6. Review the flow, events, step inputs/outputs, guardrail findings, and final result.
7. Use **Hide PHI** when inspecting sensitive test data.
8. Reconnect the test event stream if the screen offers that action.

A successful test run validates the supplied example; it does not validate all future clinical content.
The inspector's **Last run** helps relate observed execution to the selected node.

### Publish and assign

Publish a validated version and read the activation option in the dialog.
Use the management list for clone/version history, export, and available bulk operations.
Check the selected workflow set before bulk publishing, unpublishing, or deletion.
Open **Knowledge & Agents → Workflow Assignments**.
Choose the tenant/department cell and the published definition for that palette/task.
Provide the requested reason and save.
Department-specific assignments take precedence over tenant assignments.
A workflow that exists but is not assigned may never govern the consultations you expected.
Use the workflow's **Integration** view when handing its published contract to a developer.

## 12. Run a consultation in Consultation Scribe

The playground uses real tenant data and the effective signed-in account.
Before starting, confirm the patient identifier, tenant, consent, microphone access, and assigned workflow.

### Open the consultation

1. Open **Playground → Consultation Scribe**.
2. In the consultation column, select **New**.
3. Enter the patient identifier requested by the form.
4. Choose the department when needed.
5. Leave the workflow on its assignment-based default to honor department/tenant routing, or choose an offered published workflow deliberately.
6. Choose **New visit** or **Revisit**; for a revisit, choose the previous consultation where offered.
7. Declare **Spoken language** if known.
8. Add **Previous case notes** if relevant and permitted.
9. Open the consultation and verify its actual governing-workflow information.

Spoken language describes the encounter; it does not set the output note's language.
The capture language mode is another control; **Auto (code-switch)** leaves the system without an explicit language restriction.
The selected workflow determines the participating transcription and note-generation agents.

### Capture and supplement the encounter

Start recording and grant the browser's microphone permission.
Check the level indicator and live transcript to verify useful audio is arriving.
Read connection, fallback, consent, and degradation notices instead of assuming that a moving timer proves a complete transcript.
Pause, stop, or use an offered fallback according to the session controls.
Add case-note context or attachments through the workspace controls when supplementary material is needed.
The three workspace columns can be resized; the layout persists for the user.

### Review the note and evidence

After stopping, wait for finalization and the saved draft.
Use **Generate note** when a manual generation is offered; the screen shows job progress and **Cancel generation** while it runs.
Review the note's sections and their provisional, confirmed, or locked state.
Inspect clinical suggestions, correction proposals, assurance findings, and citation evidence where available.
Select a citation to inspect its source transcript evidence.
Confirm individual sections only after checking their content.
Edit the note where allowed, then save the edit.
If incoming content or another save conflicts with your edit, compare it before choosing the offered keep/accept/overwrite action.
Use **Copy** to copy the saved draft content, or the live running summary when no saved draft exists, into your approved destination.
An unsaved edit buffer is not what this Copy action reads; save the edit first if that is the version you need to transfer.
Copying does not sign or approve the consultation.

### Sign and handle safety findings

Read all visible guardrail warnings and holds.
A block can require a supported resolution before the workflow resumes.
Use only the resolution choices offered for that specific notice.
If the console reports **Paused: patient details could not be protected**, do not assume ordinary retry will bypass its protection requirement.
Some inbound holds can be resolved and signed in one **Resolve and sign** dialog; a hold with no permitted signing resolution keeps signing unavailable.
Signing with warnings records your acknowledgment; the confirmation is part of the approval.
Select **Sign & save** only after the note and unresolved findings have been reviewed.
A signed note shows **Signed**.
A finalized/locked section cannot be confirmed again; if a section changed while you reviewed it, reload before trying again.
Closed consultations can be unsigned or approved outcomes; read the lifecycle label rather than treating every closed row as signed.
The exact reopening, resume, and timeout behavior depends on the available action and configured policy.

## 13. Inspect consultations, evidence, and processing jobs

### Find a consultation

Open **Clinical → Consultations**.
Use the date range, search, and available facets to narrow the list.
The aggregate chart can compare new and revisit consultations over the chosen granularity.
A platform administrator can see an aggregate without a working tenant; select the owning tenant before opening tenant-scoped activity details.
Open a row to inspect patient, doctor, department, type, timestamps, parent encounter, lifecycle, and processing information.
The **Workflow** information distinguishes an actual governed run from **Not governed by a workflow**.
Read the encounter lifecycle and processing chips separately:

| Lifecycle label      | Meaning                                                     |
| -------------------- | ----------------------------------------------------------- |
| Open                 | The encounter is open.                                      |
| Recording            | Recording is active.                                        |
| Paused               | Capture is paused.                                          |
| Stopped              | Capture has stopped; processing or review can still remain. |
| Approved             | The encounter has been approved.                            |
| Closed (approved)    | The encounter is closed with approval.                      |
| Closed (no approval) | The encounter is closed without approval.                   |

**Finalizing transcript**, **Summarizing**, **Processing attachment**, **Awaiting review**, and **Processing failed** describe ongoing/resulting work, not additional lifecycle states.
**Note ready** means a stopped encounter has finished its note; it does not mean the clinician approved it.
Reason badges such as **Guardrail hold**, **Patient-detail protection unavailable**, **Note generation failed**, or **Note coverage gaps** explain the processing state.

A generated note by itself does not establish that the supervising workflow ran successfully.
Follow **View run** when present to inspect the responsible execution.

Open the consultation activity page to review the consultation timeline and AI-run details.
Filter by activity type, guardrail outcome, agent, node, execution outcome, or stop reason as offered.
Inspect the selected item's details, segment execution, and recap to understand what happened.
The prompt inspector distinguishes composed content from what was sent to the provider.
Stored prompts can be absent for older records or after retention; an empty inspector is not proof that no prompt was used.
The separate consultation-review deep link shows claims and click-to-source transcript evidence where a citation map exists.

### Inspect transcription jobs

Open **Clinical → Transcription jobs**.
Review the queued/running/completed/failed counts and filter the job table.
Open a job for identifiers, status, detail, and the available live-stream events.
This administration screen is read-only; create audio jobs from Live Transcription's batch upload or the integrating application.
Copy the job and consultation identifiers when escalating a processing failure.

## 14. Use the other playgrounds

### Live Transcription: streaming

1. Open **Playground → Live Transcription**.
2. Choose the **Transcription agent** and supported **Language** mode.
3. Select **Streaming session → Start session**.
4. Grant microphone permission and check the audio meter.
5. Read partial text as provisional and final text as finalized segments.
6. Review speaker labels, elapsed time, and any reconnect or dropped-audio notices.
7. Select **Stop session** when finished.
8. Review the retained session transcript before beginning another session.

A **Transcript incomplete** notice means some produced text did not reach the screen.
A dropped-audio notice describes missing audio and is a different problem.
A quota warning requires available capacity; repeatedly starting sessions does not increase the allowance.

### Live Transcription: batch upload

Open **Batch upload** and choose/drop one or more supported audio files.
Each file becomes a separate transcription job in the batch queue.
Select a queued or past job to inspect its transcript.
Use the provided retry action if a transcript or job list did not load.
Wait for the actual job result before interpreting an upload acknowledgment as transcription completion.
File limits and format acceptance are determined by the active service configuration.

### My Voice Enrollment & Profiles

Open **Playground → My Voice Enrollment & Profiles**.
Provide the required voice samples using recording/upload controls and name the profile.
Review the enrollment result, then choose the profile's active state where offered.
Existing profiles appear in **Voice profiles**.
If diarization is disabled, the enrollment screen explains the blocking condition.
Deleting a profile permanently removes the enrolled biometric model and stops future live sessions attaching it.
The profile belongs to the effective user; do not enroll another person's voice under your own identity.

### My DNA Writing Style

Open **Playground → My DNA Writing Style**.
Generate a style from the offered notes or pasted text samples.
Use authored examples that represent the clinician's intended writing conventions.
Review the resulting style text and any safety warning.
Edit with a reason when appropriate, and inspect **My reports** and version history.
Use **Use my DNA style** to control whether your style is applied where supported.
The ingest interface can accept writing samples with written-at time, kind, and source reference.
Redaction rules are separate controls that can remove or rewrite matched spans when supported.
Erasure controls remove the chosen report or personal writing-style profile; read the scope before confirming.
An impersonation gate can prevent unsupported operations; it is an access decision, not a request to use another user's identifier.

### LLM Playground

Open **Playground → LLM Playground → Text generation**.
Choose the offered provider/model and enter the prompt and optional system prompt.
Set temperature, output-token limit, reasoning settings, and streaming only where supported by that model.
Use assembled mode when testing template/context/visit-type and DNA inputs; inspect the assembly debugging output where needed.
Start the task, watch its status, and inspect/copy the response.
A blocked PHI-protection state is a safety outcome to resolve, not a successful generation.
The **Guardrails** tab analyzes or screens supplied text and shows the verdict.
The **NER** tab extracts entities from clinical text.
Refresh the provider catalogs when the available choices appear out of date.

## 15. Maintain institutional knowledge and writing-style memory

### Knowledge Base

Open **Knowledge & Agents → Knowledge Base**.
Browse existing institutional documents and open a row.
Review **Overview**, source, MIME type, checksum, status, approval metadata, ingestion time, and chunk count.
Open **Chunks** to inspect the indexed segments after processing.
The current console offers refresh, inspection, archive, and delete actions.
It does **not** offer a source upload/register/approve form; coordinate document intake with the supported external administration process.
Archiving preserves the listed record and its chunks/vectors; it is a governance state change.
Deletion removes the document from active use and requires confirmed vector cleanup; if cleanup cannot be confirmed, the operation fails without deletion.
There is no automatic expiration workflow exposed by this screen.

### Organization-wide DNA writing-style memory

Open **Knowledge & Agents → DNA writing style memory**.
Use the report list to find the clinician, inspect the style, and compare versions.
Generate a report for the intended clinician rather than assuming a report belongs to the administrator viewing it.
Use **Memory** to inspect feedback samples and their consumed/source state.
Deleting a memory sample prevents it feeding future reports; it does not rewrite an existing report.
Use **Ingest** for supported `.json`, `.csv`, or `.txt` historical samples and select the clinician carefully.
Use **Schedule** to review regeneration enabled state, cron expression, and minimum new-sample threshold.
**Run regeneration now** queues eligible clinicians under the current settings; it does not guarantee every clinician has enough input.
Erasing a clinician's writing-style information is broader than deleting one memory sample; read the confirmation scope.

## 16. Inspect workflow and harness execution

These screens require the Workflow & Harness console feature to be enabled and the relevant permissions.

Open **Workflow & Harness → Workflow Runs**.
Filter by definition slug, status, trigger, dates, and whether to include sandbox runs.
Open a run to inspect graph/list traces, node inputs, outputs, errors, guardrail activity, and live updates.
Use replay controls to move through recorded steps without rerunning the workflow.
Loop drill-downs distinguish individual iterations.
A degraded step can produce a completed-with-warnings outcome; inspect what was skipped or substituted.
A retention-pruned trace cannot be reconstructed through the replay controls.
Use gate-approval or retry actions only when offered and appropriate to the current run state.

Open **Harness policy** to inspect/edit the tenant policy within your authority.
Read the effective inherited values before creating an override.
The completion-timeout summary points to its settings owner; do not assume every displayed policy summary is editable here.
Elevated **Live config** and **Global default** tabs link or summarize their authoritative Agentic policy editor where applicable.
Use **Harness workflows** to inspect managed workflow state and available signals.
Use **Harness observability** for the available audit, evaluation, golden-set, and edit-exemplar panels.
Do not confuse these operational workflow instances with the authored definitions in Workflow Studio.

## 17. Configure settings, guardrails, and tool connections

### Settings registry

Open **Platform Ops → Settings registry**.
Search the catalog and filter by category, tier, scope, and editability.
Open a setting to inspect **Value** and **Governance**.
Check the source scope, permitted write scope, inherited value, and any guardrails before editing.
Enter a supported value, select the intended scope, and complete any kill-switch acknowledgment.
Reset an override only when inheritance is intended.
A platform-only or read-only setting can be visible without being editable by a tenant administrator.
Use this registry for descriptor-governed settings rather than guessing a raw key name.

### Settings rows & secrets

Open **Platform Ops → Settings rows & secrets** for the legacy raw-row and secret administration surface.
Use its create/edit/delete controls only for known supported keys.
Deleting a setting causes the consumer's fallback behavior; it does not rotate credentials held by an external provider.
Secret handling is distinct from ordinary text configuration: use the credential controls and approved references offered by the form.

### Tenant guardrail rules

Open **Identity & Access → Guardrail rules**.
Inspect the tenant's available checks, inherited state, and locks.
Change enabled state only where the platform permits it.
Tenant rule controls do not grant authority to change platform violation actions, prompts, or locks.

### Platform Guardrail control

Platform administrators open **AI Platform → Guardrail control**.
Clear the working tenant to edit platform-wide controls; select a working tenant for the Rules tab's per-tenant overrides.
**Rules** manages enabled state, violation action, overrides, locks, categories, and applicable region caps.
**Prompts** maintains the judge prompt/criteria keys exposed by the policy catalog.
**Parameters** manages supported judge-lane settings and related residency information.
Use the dry-run panel with representative inbound/outbound samples to inspect verdicts.
Use revision history to inspect prior changes and available restore/reset operations.
**Monitoring** provides decision counts, flagged categories, tenant/model breakdowns, latency, cache, queue, and circuit-breaker information.
If the policy-key catalog is unavailable, the console fails closed for those writes; escalate the deployment problem.
The Security policy screen links here for guardrail availability rather than duplicating the editor.

### Tools & MCP

**Currently unavailable:** this console release locks Tools & MCP off even if a platform administrator sets its backend feature flag to enabled. Changing Feature availability cannot expose it. Contact the platform team if this capability is required.

The retained, inactive screen source defines server name, base URL, description, PHI boundary, tool allowlist, Vault auth path, and enabled state. These are an inventory of the parked implementation, not a supported click-path in this release. Existing backend connector permissions do not make the console screen available.

## 18. Protect, browse, and restore stored data

### Storage browser

Open **Platform Ops → Storage browser**.
Choose a bucket, navigate prefixes, and search its objects using the offered controls.
Platform administrators can browse the cross-tenant bucket inventory; tenant accounts remain scoped.
Select an object to use available download/delete actions.
Use **Upload files** only in the intended bucket/prefix.
An object deletion removes stored content, not just a table row; confirm its identity carefully.

### Tenant storage administration — platform administrators

Open **Tenancy → Tenant storage**.
**Buckets** lists tenant bucket registrations and opens the bucket browser.
Use **Provision tenant buckets** to create the standard set for the intended tenant.
Use **Register existing bucket** only with the exact physical bucket name and correct owner.
**Defaults** manages the platform storage fallback.
**Configs** manages supported tenant provider/topology settings, endpoints, region, public-download endpoint, and credential references.
A tenant without a storage config uses the platform default.
**Access keys** creates scoped storage credentials; copy the secret when it is first shown.
Deleting a key stops its consumers; deleting a bucket requires understanding its stored contents and the confirmation.

### Tenant checkpoints

1. Open **Tenancy → Checkpoints**.
2. Select **Create checkpoint**.
3. Enter a label and choose whether to **Include media**.
4. Set and confirm a passphrase if required.
5. Start creation and inspect the checkpoint's status, kind, size, media flag, and expiry.
6. Download the completed checkpoint through its detail drawer when needed.

Use **Upload checkpoint** to upload a compatible `.hcp` file and inspect progress.
Do not rename an arbitrary archive to `.hcp` and assume it is a valid checkpoint.
For a restore, choose the intended checkpoint and read the destructive scope carefully.
Select **What to restore**: **Configuration and content**, **Users and access**, or, for platform administrators only, **Clinical data**.
Clinical restore overwrites live clinical records with the checkpoint copy.
Provide **Your password**, type the current tenant name exactly, and provide the policy-required reason.
A safety checkpoint is taken first, and the tenant remains read-only until the restore finishes.
If another restore already holds the tenant lock, honor the read-only banner and wait for its result rather than trying other write screens.
Review **Restore history** after completion.
A restore is a tenant-data operation; schedule it with the organization's owner and verify the working tenant before starting.
Cancel or delete a checkpoint only when its state allows the action.

## 19. Monitor health, releases, activity, and costs

### Overview

**Overview → Dashboard** shows a platform view to elevated accounts and a tenant view to tenant administrators.
Use it for the available usage, health, and recent administrative activity summaries.
**Monitoring** shows the service-health/telemetry information available to your role.
**Releases** shows service version and release-registry information.
The separate **What's new** dialog and `/changelog` page contain human-readable release notes.
Release-note administration is available only to authorized accounts.

### AI runs and generation metrics — platform administrators

**Platform Ops → AI operations — runs** inspects a selected tenant's agentic sessions, trajectories, and gate queue.
Choose a working tenant first; platform-only access does not make the underlying run data tenant-free.
Inspect each step's model, generation statistics, and outcome.
Signals and workflow cancellation affect running work; confirm the target session before using them.
**AI operations — metrics** summarizes time-to-first-token, tokens per second, stop reasons, regeneration, and gate-pending telemetry for the selected tenant.
**Consumption & cost** provides consumption/spend views and links to reconciliation where available.
Consumption telemetry is distinct from issued invoices.

### Queues, jobs, and schedulers — platform administrators

Open **Queues & jobs**, choose a queue, and inspect job state, attempts, progress, payload, return value, and error information.
Use pause/resume at the appropriate queue level.
Retry failed jobs only after understanding whether the operation is safe to repeat.
Bulk retry and remove act on selected jobs.
Removal permanently deletes a job and its queue data.
**Clean queue** removes jobs in the chosen state; verify the state and retention implications before confirming.
Open **Schedulers** to inspect recurring work, edit a cron expression, or change enabled state where offered.
Disabling a schedule stops future firing until re-enabled.

### Audit logs

Platform administrators open **Platform Ops → Audit logs**.
Filter by the available actor, action, result, event, tenant, resource, and date controls.
Open an event to inspect its timestamp, actor, IP, resource identifiers, data, previous data, and metadata.
Copy the event ID when escalating or retaining an audit reference.
This screen reads append-only audit events; it is not a place to edit history.

### Billing and entitlements — platform administrators

Open **Tenancy → Entitlements & plans** to review plan capabilities and limits.
Edit a plan only after understanding the tenants that use it.
Tenant overrides can be inspected by tenant ID and applied or cleared with confirmation.
Clearing an override returns the tenant to its plan defaults.
Disabling entitlement enforcement bypasses limits/platform feature constraints broadly; read its warning.
**Run trial expiry** examines trial tenants and applies configured fallback plans to expired trials.

Open **Tenancy → Billing & invoices** and select the working tenant.
Choose the billing period and **Compute draft**.
Open the invoice to inspect line items and adjustments before finalizing.
Use **Finalize**, **Void**, or **Add credit memo** only for the appropriate invoice state.
A credit memo requires a reason code and amount; verify the amount unit shown by the form.
**Rate card** shows SELL rates; **Supersede rate** requires integer micros, effective UTC time, and book version.
The screen warns that placeholder SELL rates can apply until real rates are seeded; do not treat a draft as a validated commercial quote.

## 20. Platform security, feature controls, and inference operations

### Feature availability and action confirmations

**Platform Ops → Feature availability** controls the supported console visibility switches at their permitted scopes.
Review the effective tenant/platform value and source before changing availability.
A feature switch controls console visibility; it does not replace the resource's authorization policy.
**Action confirmations** controls which administrative actions require reason, evidence, acknowledgment, or typed confirmation.
Filter by action kind or search, stage changes, and save the intended policy.
Do not weaken confirmation policy just to bypass an unfamiliar destructive-action dialog.

### Rate limits and security policy

**Platform Ops → Rate limits** provides plans, rules, and explanation controls for effective request limits.
Inspect the rule and plan context before changing a threshold.
**Identity & Access → Security policy** governs platform credential requirements, including password length/rotation and machine-credential entropy/alphabet fields.
Changes can affect subsequently issued credentials or password requirements; coordinate with the platform owner.
Guardrail availability is maintained on Guardrail control, linked from this screen.

### Service accounts

Platform administrators open **Identity & Access → Service accounts** to issue machine identities.
Create the account with its intended permission set and scope using the form.
Copy the client secret from the one-time secret dialog and deliver it through an approved secure channel.
Inspect, rotate, disable, revoke, or delete only through the controls offered for the account.
These credentials are separate from human-user passwords, API keys, and storage access keys.
Use the developer portal's credential matrix to determine the appropriate identity for an integration.

### Inference engine and residency operations

**AI Platform → AI services** has **Readiness**, **Guardrail**, **NLP**, and **Instructions**.
Readiness shows the last stored observation; refresh it when appropriate and read its observation time.
An absent observation is not a claim that every engine is down.
Guardrail/NLP panels show service and model status; read-only service configuration is not editable from those panels.
Instructions is tenant-resolved, so choose a working tenant to inspect it.
The **LM Studio**, **vLLM**, **Ollama**, and **llama.cpp** entries expose their native console management surfaces.
Inspect the relevant engine's actual status and available controls rather than assuming every engine supports the same operation.
**Model residency** shows model loads, host/GPU information, policies, and recommendations.
Preview placement before loading; review size/budget and affected live paths before unload or reload.
Pinning or changing idle policy alters residency behavior, not the agent's model binding.
Use the readiness subpage for enforcement-readiness checks.
Link an observed running instance to a catalog model only when the identity is correct.

### Advanced operations

When enabled, **Agentic policy** owns the platform agentic-loop policy, engine kill-switch, and Agentic context settings.
It can affect every tenant relying on platform defaults; review scope and audit reason before saving.
When enabled, **MLflow** presents a native gateway-mediated view for the available tracking/registry information.
It does not make the unavailable MLflow model-registration tab functional.
**Database Studio** is an advanced platform data-administration surface; use only for an authorized data operation and review the exact target before writing.
Everyday configuration should use its dedicated console screen whenever one exists.

## 21. Issue API keys and hand off integrations

1. Open **Identity & Access → API keys → New key**.
2. Choose **Purpose**: **Consultation app**, **Type generation (build tools)**, **Agents & workflows**, or **Custom**.
3. Enter a name that identifies the consuming application and environment.
4. Set **Expires** if required.
5. Review **Show all scopes** and change scopes only when you understand the integration's needs.
6. Create the key and copy it from the one-time dialog.
7. Confirm **I stored this key securely**, then close the dialog.

The console cannot show the original secret again.
If it is lost, rotate rather than trying to recover the old text.
Rotation issues a new secret and leaves the old key usable for a 24-hour grace window; update all consumers within that window.
Revocation rejects authenticated requests immediately and cannot be undone.
Deleting a key removes its console row and usage history and interrupts active consumers.
The key-usage drawer helps inspect calls, last use, scopes, expiry, and rate limit.
API keys do not grant universal console administration.

Use **Account menu → Developer** for the API documentation portal.
Use its reference/SDK links for the role-appropriate contract and SDK guidance.
Use **Call an agent or workflow** for published invocation examples, protocol choices, and the credential matrix.
Give the integrator the tenant key, department codes, patient/staff identifier contract, published schema/workflow/agent identifiers, allowed browser origin, and approved credential through appropriate channels.
Never include secrets in a support screenshot, release note, workflow description, or this guide.

## 22. Common problems and next actions

| What you see                           | What to check or do                                                                                            |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Select a working tenant                | A platform account needs an organization selected before this tenant screen can load.                          |
| A missing menu or unavailable page     | Check effective role/permissions and Feature availability; direct navigation does not bypass them.             |
| No matching rows                       | Clear date, search, and facet filters; check tenant scope.                                                     |
| Record not found                       | Check the identifier and owning tenant; cross-tenant records can be deliberately reported as absent.           |
| A version-conflict message             | Reload, review the latest record, and reapply your intended edit.                                              |
| Microphone denied                      | Grant permission in browser/site settings, verify the device, then start a fresh session.                      |
| Transcript incomplete or audio dropped | Read the specific notice; distinguish lost transcript text from lost audio and review final results carefully. |
| A queued upload but no transcript      | Inspect the separate job's status and errors; upload completion is not processing completion.                  |
| Missing patient consent                | Record the correct purpose grant after obtaining consent; ensure the patient identifier matches.               |
| Not governed by a workflow             | Check tenant/department assignment and the actual dispatch result, then inspect the run/error.                 |
| A workflow refuses a new context kind  | Inspect its schema-version pin and republish against the intended version.                                     |
| No selectable model                    | Check registry provider/task, availability, readiness, entitlement, and intended provider connection.          |
| Model is registered but task fails     | Check whether the engine can serve/load it and whether the effective provider is enabled and credentialed.     |
| PHI protection or guardrail block      | Read and resolve the supported hold; do not treat it as a generic retryable generation failure.                |
| No Knowledge Base upload button        | This UI inspects/governs existing documents; coordinate source intake through the supported external process.  |
| No stored prompt or trace              | Inspect retention/record age and supported run detail; the console cannot recreate pruned evidence.            |
| Session expired                        | Sign in again and return to the intended screen.                                                               |

For escalation, provide the screen address, tenant name, record/job/run ID, action and time, exact visible error, and a redacted screenshot when useful.
Avoid patient content and credentials in general support channels.

## Appendix A. Complete route coverage and access map

The following inventory comes from the console's current route and navigation definitions.
**Platform** means a `SUPER_ADMIN` route group; **Shared** means permissioned administration that can serve tenant or platform accounts; **Tenant** means a tenant data/content screen; **Signed in** means the authenticated playground family.
A role alone does not guarantee every action: the listed permissions and server checks still apply.

| Domain           | Menu label                     | Route                            | Audience  | Any listed permission                                      | Console feature switch                |
| ---------------- | ------------------------------ | -------------------------------- | --------- | ---------------------------------------------------------- | ------------------------------------- |
| overview         | Dashboard                      | `/dashboard`                     | Shared    | manage:PlatformMetrics, read:TenantTelemetry               | —                                     |
| overview         | Monitoring                     | `/monitoring`                    | Shared    | manage:all, read:TenantTelemetry                           | —                                     |
| overview         | Releases                       | `/releases`                      | Shared    | manage:all, read:TenantTelemetry                           | —                                     |
| tenancy          | Tenants                        | `/tenants`                       | Platform  | manage:Tenant, update:Tenant                               | —                                     |
| tenancy          | Entitlements & plans           | `/entitlements`                  | Platform  | manage:all                                                 | —                                     |
| tenancy          | Tenant storage                 | `/tenants/storage`               | Platform  | manage:Tenant, read:Storage                                | —                                     |
| tenancy          | Billing & invoices             | `/billing`                       | Platform  | manage:all                                                 | —                                     |
| tenancy          | Tenant profile                 | `/tenant-profile`                | Shared    | read:Tenant, update:Tenant                                 | —                                     |
| tenancy          | Departments                    | `/departments`                   | Tenant    | manage:Department                                          | —                                     |
| tenancy          | Checkpoints                    | `/checkpoints`                   | Tenant    | read:TenantCheckpoint, manage:TenantCheckpoint             | —                                     |
| platform-ops     | Feature availability           | `/features`                      | Platform  | manage:all                                                 | —                                     |
| platform-ops     | Action confirmations           | `/action-confirmations`          | Platform  | manage:all                                                 | —                                     |
| platform-ops     | Rate limits                    | `/rate-limits`                   | Platform  | manage:all                                                 | —                                     |
| platform-ops     | AI operations — runs           | `/ai-operations/runs`            | Platform  | manage:all                                                 | —                                     |
| platform-ops     | AI operations — metrics        | `/ai-operations/metrics`         | Platform  | manage:all                                                 | —                                     |
| platform-ops     | Consumption & cost             | `/ai-operations/consumption`     | Platform  | manage:all                                                 | —                                     |
| platform-ops     | Queues & jobs                  | `/queues`                        | Platform  | manage:all                                                 | —                                     |
| platform-ops     | Schedulers                     | `/schedulers`                    | Platform  | manage:all                                                 | —                                     |
| platform-ops     | Audit logs                     | `/audit-logs`                    | Platform  | read:AuditLog                                              | —                                     |
| platform-ops     | Database Studio                | `/db-studio`                     | Platform  | manage:all                                                 | —                                     |
| platform-ops     | Agentic policy                 | `/agentic-policy`                | Platform  | manage:all                                                 | console.agenticPolicy.enabled         |
| platform-ops     | MLflow                         | `/ai-services/mlflow`            | Platform  | manage:all                                                 | console.mlflow.enabled                |
| platform-ops     | Settings registry              | `/settings-registry`             | Shared    | read:GlobalSetting, manage:GlobalSetting                   | —                                     |
| platform-ops     | Settings rows & secrets        | `/settings`                      | Shared    | manage:GlobalSetting                                       | —                                     |
| platform-ops     | Tools & MCP                    | `/tools-mcp`                     | Shared    | manage:McpServer                                           | console.tools.mcp.enabled; locked off |
| platform-ops     | Storage browser                | `/storage`                       | Tenant    | read:Storage, manage:Storage                               | —                                     |
| ai-platform      | AI services                    | `/ai-services`                   | Platform  | manage:all                                                 | —                                     |
| ai-platform      | LM Studio                      | `/ai-services/lm-studio`         | Platform  | manage:all                                                 | —                                     |
| ai-platform      | vLLM                           | `/ai-services/vllm`              | Platform  | manage:all                                                 | —                                     |
| ai-platform      | Ollama                         | `/ai-services/ollama`            | Platform  | manage:all                                                 | —                                     |
| ai-platform      | llama.cpp                      | `/ai-services/llama-cpp`         | Platform  | manage:all                                                 | —                                     |
| ai-platform      | Model residency                | `/model-residency`               | Platform  | manage:all                                                 | —                                     |
| ai-platform      | Guardrail control              | `/guardrails/control`            | Platform  | manage:all                                                 | —                                     |
| ai-platform      | AI models                      | `/ai-models`                     | Shared    | read:AiModel                                               | —                                     |
| ai-platform      | AI providers                   | `/ai-providers`                  | Shared    | read:GlobalSetting, manage:GlobalSetting                   | —                                     |
| knowledge-agents | Quick start                    | `/quick-start`                   | Tenant    | manage:Agent, manage:WorkflowDefinition                    | —                                     |
| knowledge-agents | Agents                         | `/agents`                        | Tenant    | manage:Agent                                               | —                                     |
| knowledge-agents | Prompts                        | `/prompt-templates`              | Tenant    | manage:PromptTemplate                                      | —                                     |
| knowledge-agents | Context Schemas                | `/context-schemas`               | Tenant    | manage:ConsultationContextSchema                           | —                                     |
| knowledge-agents | Document Templates             | `/document-templates`            | Tenant    | manage:DocumentTemplate                                    | —                                     |
| knowledge-agents | Knowledge Base                 | `/knowledge`                     | Tenant    | manage:KnowledgeDocument                                   | —                                     |
| knowledge-agents | DNA writing style memory       | `/dna-writing-styles`            | Tenant    | manage:DnaWritingStyleReport                               | —                                     |
| knowledge-agents | Workflow Studio                | `/workflow-studio`               | Tenant    | manage:WorkflowDefinition                                  | —                                     |
| knowledge-agents | Workflow Assignments           | `/workflow-studio/assignments`   | Tenant    | manage:WorkflowDefinition                                  | —                                     |
| clinical         | Patient consent                | `/consent`                       | Tenant    | manage:ConsentGrant                                        | —                                     |
| clinical         | Transcription jobs             | `/audio/transcription-jobs`      | Tenant    | read:TranscriptionJob, manage:Tenant                       | —                                     |
| clinical         | Consultations                  | `/consultations`                 | Tenant    | manage:Consultation                                        | —                                     |
| workflow-harness | Harness policy                 | `/harness/policy`                | Tenant    | read:HarnessPolicy, manage:HarnessPolicy                   | console.workflowHarness.enabled       |
| workflow-harness | Harness observability          | `/harness/observability`         | Tenant    | read:HarnessAudit, read:HarnessEval, read:HarnessWorkflow  | console.workflowHarness.enabled       |
| workflow-harness | Harness workflows              | `/harness/workflows`             | Tenant    | read:HarnessWorkflow, manage:HarnessWorkflow               | console.workflowHarness.enabled       |
| workflow-harness | Workflow Runs                  | `/workflow-runs`                 | Tenant    | read:WorkflowRun                                           | console.workflowHarness.enabled       |
| identity-access  | Security policy                | `/security-policy`               | Platform  | manage:all                                                 | —                                     |
| identity-access  | Service accounts               | `/service-accounts`              | Platform  | manage:all                                                 | —                                     |
| identity-access  | Users                          | `/users`                         | Shared    | manage:User                                                | —                                     |
| identity-access  | Roles                          | `/rbac/roles`                    | Shared    | read:Role, manage:Role                                     | —                                     |
| identity-access  | Policies                       | `/rbac/policies`                 | Shared    | read:Policy, manage:Policy                                 | —                                     |
| identity-access  | API keys                       | `/api-keys`                      | Shared    | read:ApiKey, manage:ApiKey                                 | —                                     |
| identity-access  | Identity providers             | `/identity-providers`            | Tenant    | read:TenantIdentityProvider, manage:TenantIdentityProvider | —                                     |
| identity-access  | Allowed origins                | `/allowed-origins`               | Tenant    | read:TenantAllowedOrigin, manage:TenantAllowedOrigin       | —                                     |
| identity-access  | Guardrail rules                | `/guardrails`                    | Tenant    | read:TenantGuardrailPolicy                                 | —                                     |
| playground       | Consultation Scribe            | `/playground/consultation`       | Signed in | Any authenticated user                                     | —                                     |
| playground       | Live Transcription             | `/playground/live-transcription` | Signed in | Any authenticated user                                     | —                                     |
| playground       | My Voice Enrollment & Profiles | `/playground/voice-profiles`     | Signed in | Any authenticated user                                     | —                                     |
| playground       | My DNA Writing Style           | `/playground/dna-writing-style`  | Signed in | Any authenticated user                                     | —                                     |
| playground       | LLM Playground                 | `/playground/llm`                | Signed in | Any authenticated user                                     | —                                     |

### Additional pages and links outside the domain rail

| Page/address                            | How to reach it or what it does                                                              |
| --------------------------------------- | -------------------------------------------------------------------------------------------- |
| `/`                                     | Entry route that directs users into the application.                                         |
| `/login`                                | Password/organizational sign-in and forgotten-password entry.                                |
| `/register`                             | Conditional self-service new-organization registration.                                      |
| `/verify-email`                         | Completes the emailed registration-verification flow.                                        |
| `/reset-password`                       | Completes the emailed password-reset flow.                                                   |
| `/account`                              | User-menu Account; effective identity, departments, stored settings and preferences.         |
| `/developer`                            | User-menu Developer; requires API-documentation read authority.                              |
| `/developer/invoke`                     | User-menu Call an agent or workflow; same documentation authority.                           |
| `/developer/reference`                  | Linked API-reference projection; exposed contract depends on authority.                      |
| `/developer/sdk`                        | Linked SDK documentation.                                                                    |
| `/changelog`                            | Human-readable release-note timeline and permitted note management.                          |
| `/tenants/[id]`                         | Tenant detail from the Tenants list.                                                         |
| `/users/[id]`                           | User detail from the Users list.                                                             |
| `/queues/[name]`                        | Queue jobs/details from Queues & jobs.                                                       |
| `/context-schemas/[id]`                 | Definition, usage, settings, and version details.                                            |
| `/workflow-studio/[definitionId]`       | Composer, Test, and Integration for a definition; `new` is the creation path used by the UI. |
| `/workflow-runs/[runId]`                | Trace, replay, and step details for a tenant run.                                            |
| `/consultations/[id]`                   | Tenant-scoped consultation activity/timeline.                                                |
| `/consultation-review?consultationId=…` | Deep-linked claims and source evidence review.                                               |
| `/model-residency/readiness`            | Platform readiness/enforcement checks linked from residency operations.                      |
| `/ai-operations/reconciliation`         | Platform consumption-reconciliation detail linked from operations.                           |
| `/ai-platform`                          | Legacy redirect to `/ai-providers`.                                                          |
| `/prompt-studio`                        | Legacy redirect to `/prompt-templates?tab=governance`.                                       |
| `/pstudio`                              | Legacy redirect to `/db-studio`.                                                             |
| `/harness/pipeline-policy`              | Legacy redirect to `/workflow-studio/assignments`.                                           |
| `/playground/workbench`                 | Legacy redirect to Workflow Studio; preserves a supplied definition ID.                      |

The route inventory does not imply identical access for every user. Some direct pages are linked only from their parent screen, and legacy redirects are not separate capabilities.

## Appendix B. Source evidence and review boundaries

This is a code-aligned guide, not a claim that every optional external provider or service was exercised during its preparation.
The review inspected the Next.js pages, navigation, client screens, dialogs, and existing end-user documentation.
No database reset, service deployment, credential inspection, or production mutation was needed to prepare it.
Where a screen depends on configured providers, catalogs, feature gates, or permissions, the procedure explicitly follows the choices actually offered by the deployment.

| Guide area                                                 | Primary UI evidence                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Routes, menu names, role and feature visibility            | [Navigation configuration](../../apps/admin-console/src/shared/navigation/nav-config.ts), [ability checks](../../apps/admin-console/src/shared/auth/ability.ts)                                                                                                                                       |
| Tenant selection and identity context                      | [Working-tenant selector](../../apps/admin-console/src/shared/layout/tenant-switcher.tsx), [tenant gate](../../apps/admin-console/src/shared/tenant-scope/working-tenant-gate.tsx), [user menu](../../apps/admin-console/src/shared/layout/user-menu.tsx)                                             |
| Sign-in, registration, recovery                            | [Authentication screens](../../apps/admin-console/src/features/auth/components/)                                                                                                                                                                                                                      |
| Tenant onboarding, plans, lifecycle                        | [Tenant screens and dialogs](../../apps/admin-console/src/features/tenants/components/)                                                                                                                                                                                                               |
| Tenant profile and personal preferences                    | [Account screens](../../apps/admin-console/src/features/account/components/)                                                                                                                                                                                                                          |
| Departments and memberships                                | [Department screens](../../apps/admin-console/src/features/departments/components/)                                                                                                                                                                                                                   |
| People, role assignment, security                          | [User screens](../../apps/admin-console/src/features/users/components/), [roles and policies](../../apps/admin-console/src/features/rbac/components/)                                                                                                                                                 |
| Organizational sign-in and browser origins                 | [Identity providers](../../apps/admin-console/src/features/identity-providers/components/), [allowed origins](../../apps/admin-console/src/features/allowed-origins/components/)                                                                                                                      |
| Patient consent                                            | [Consent register and dialogs](../../apps/admin-console/src/features/consent/components/)                                                                                                                                                                                                             |
| Provider inheritance and credentials                       | [Provider connections](../../apps/admin-console/src/features/ai-providers/components/)                                                                                                                                                                                                                |
| Model registry, downloads, unsupported MLflow registration | [Model registry](../../apps/admin-console/src/features/ai-models/components/)                                                                                                                                                                                                                         |
| Input context and publication impact                       | [Context-schema screens](../../apps/admin-console/src/features/context-schemas/components/)                                                                                                                                                                                                           |
| Clinical note shapes                                       | [Document-template screens](../../apps/admin-console/src/features/document-templates/components/)                                                                                                                                                                                                     |
| Prompts, versions, testing                                 | [Prompt-template screens](../../apps/admin-console/src/features/prompt-templates/components/)                                                                                                                                                                                                         |
| Agents, tasks, assignments, publication                    | [Agent screens](../../apps/admin-console/src/features/agents/components/)                                                                                                                                                                                                                             |
| Guided setup                                               | [Quick start](../../apps/admin-console/src/features/quick-start/components/quick-start-screen.tsx)                                                                                                                                                                                                    |
| Workflow authoring, assignment, testing                    | [Workflow Studio](../../apps/admin-console/src/features/workflow-studio/components/)                                                                                                                                                                                                                  |
| Clinical recording, notes, evidence, approval              | [Consultation Scribe](../../apps/admin-console/src/features/playground-consultation/components/consultation-demo-screen.tsx), [scribe workspace panels](../../apps/admin-console/src/features/playground-consultation/components/scribe/)                                                             |
| Clinical administration and activity                       | [Consultations](../../apps/admin-console/src/features/consultations/components/), [evidence review](../../apps/admin-console/src/features/consultation-review/components/), [transcription jobs](../../apps/admin-console/src/features/transcription-jobs/components/)                                |
| Standalone streaming and batch upload                      | [Live Transcription](../../apps/admin-console/src/features/playground-live-transcription/components/)                                                                                                                                                                                                 |
| Personal voice and style                                   | [Voice profiles](../../apps/admin-console/src/features/playground-voice-profiles/components/), [DNA playground](../../apps/admin-console/src/features/playground-dna-style/components/)                                                                                                               |
| Text generation, guardrails, entities                      | [LLM Playground](../../apps/admin-console/src/features/playground-llm/components/)                                                                                                                                                                                                                    |
| Institutional document UI limitations                      | [Knowledge document list](../../apps/admin-console/src/features/knowledge/components/knowledge-documents-list.tsx), [document details](../../apps/admin-console/src/features/knowledge/components/knowledge-document-detail-drawer.tsx)                                                               |
| Tenant style memory, ingestion, schedule                   | [DNA writing styles](../../apps/admin-console/src/features/dna-writing-styles/components/)                                                                                                                                                                                                            |
| Run traces, gates, replay                                  | [Workflow Runs](../../apps/admin-console/src/features/workflow-runs/components/)                                                                                                                                                                                                                      |
| Harness policies and evaluation                            | [Harness policy](../../apps/admin-console/src/features/harness-policy/components/), [harness operations](../../apps/admin-console/src/features/harness-ops/components/)                                                                                                                               |
| Governed and raw settings                                  | [Settings registry](../../apps/admin-console/src/features/settings-registry/components/), [settings rows](../../apps/admin-console/src/features/settings/components/)                                                                                                                                 |
| Tenant and platform guardrails                             | [Guardrail rules](../../apps/admin-console/src/features/guardrail-rules/components/), [Guardrail control](../../apps/admin-console/src/features/guardrail-control/components/)                                                                                                                        |
| External tool registry                                     | [Tools & MCP](../../apps/admin-console/src/features/tools-mcp/components/)                                                                                                                                                                                                                            |
| Storage and checkpoints                                    | [Storage administration](../../apps/admin-console/src/features/storage/components/), [object browser](../../apps/admin-console/src/features/storage-browser/components/), [checkpoints](../../apps/admin-console/src/features/tenant-checkpoints/components/)                                         |
| Dashboards, services, releases                             | [Dashboard](../../apps/admin-console/src/features/platform/components/), [Monitoring](../../apps/admin-console/src/features/monitoring/components/), [Releases](../../apps/admin-console/src/features/releases/components/), [changelog](../../apps/admin-console/src/features/changelog/components/) |
| AI session observability                                   | [Runs](../../apps/admin-console/src/features/ai-operations-runs/components/), [metrics](../../apps/admin-console/src/features/ai-operations-metrics/components/)                                                                                                                                      |
| Queued work and audit                                      | [Queues and schedules](../../apps/admin-console/src/features/queues/components/), [audit logs](../../apps/admin-console/src/features/audit-logs/components/)                                                                                                                                          |
| Plans and invoices                                         | [Entitlements](../../apps/admin-console/src/features/entitlements/components/), [billing](../../apps/admin-console/src/features/billing/components/)                                                                                                                                                  |
| Feature and confirmation policy                            | [Feature availability](../../apps/admin-console/src/features/feature-availability/components/), [action confirmations](../../apps/admin-console/src/features/action-confirmations/components/)                                                                                                        |
| Limits and credential policy                               | [Rate limits](../../apps/admin-console/src/features/rate-limits/components/), [Security policy](../../apps/admin-console/src/features/security-policy/components/)                                                                                                                                    |
| Platform machine identities and API keys                   | [Service accounts](../../apps/admin-console/src/features/service-accounts/components/), [API keys](../../apps/admin-console/src/features/api-keys/components/)                                                                                                                                        |
| AI health and model placement                              | [AI services](../../apps/admin-console/src/features/ai-services/components/), [model residency](../../apps/admin-console/src/features/model-residency/components/)                                                                                                                                    |
| Advanced operations                                        | [Agentic policy](../../apps/admin-console/src/features/agentic-policy/components/), [MLflow](../../apps/admin-console/src/features/mlflow/components/), [Database Studio](../../apps/admin-console/src/features/db-studio/components/)                                                                |

The existing [Tenant Admin User Guide](../guides/tenant-admin-user-guide.md) supplies a focused organizational onboarding narrative and screenshots; this guide expands coverage to the platform and operational screens and follows current navigation.
