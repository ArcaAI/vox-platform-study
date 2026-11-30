<!-- DRAFT for arcaai/project-hope#104. NOT POSTED. For the owner to review. -->

### Verified on the dev cluster: the agent-level toggles work

**Implementation:** TASK-1183, commit `cdb2df43f` on `dev-2.3` (pushed).
**Deployed build:** dev gateway `0.0.0-dev-2-3.06ad2b59` (commit `06ad2b59e`, which contains `cdb2df43f`), checked 2026-11-20 via `/api/v1/health`.
**Where tested:** ArcaAI UAT tenant on `https://admin.taphuynh.dev`, synthetic data only (the UAT General Medicine audio fixture).

#### What the two settings do
The note-writing agent carries `parameters.note.factLedger` and `parameters.note.citations`, each `inherit | on | off`. Both are set in the agent editor (create and edit a draft; read-only once published). `inherit` or absent (every existing agent) keeps the old behaviour. Each agent keeps its own values.

![Agent editor with both switches](evidence/agent-editor-note-switches-dark.jpg)

#### Test steps
1. Cloned the finalizer agent twice: `casenote-finalization-t1183-on` (`factLedger: on`, `citations: on`) and `-off` (`off` / `off`), and published both.
2. Cloned the UAT General Medicine workflow twice so each finalizes with one of those agents, and routed them from two otherwise unused departments (Diagnostic Imaging for `on`, Laboratory Medicine for `off`).
3. Ran the same scripted consultation through each: open, start, upload the same audio file, wait for its transcript, stop, generate the note.
4. Read the consultation's context items, AI activity and note coverage, and opened each consultation in the console.

#### Results

| | Agent `on` / `on` | Agent `off` / `off` |
|---|---|---|
| Consultation | `01a1f704-68ec-755e-a801-e7b8a168d8d0` | `01a1f704-c692-7b37-85f7-ed20a0f6a271` |
| `FACT_LEDGER` context item | **1** | **0** |
| AI activity | `FACT_LEDGER`, `ENCOUNTER_RECAP`, `NOTE` | `NOTE` only |
| Note coverage | `gaps` (`missing_fact` ×2, `unstated_fact` ×1) | `unchecked` / **`ledger_disabled`** |
| Citation markers in the stored note (e.g. `[A1]`) | **33** | **0** |
| Console | "Note coverage gaps (2)" badge, source chips on claims | no coverage badge, no markers in the text |

The `on` agent produced a ledger although the platform default for the ledger is off on dev (TASK-1177), so the agent setting wins as designed.

![ON run in the console](evidence/consultation-on-dark.jpg)
![OFF run in the console](evidence/consultation-off-dark.jpg)

Raw results: `evidence/t1183-on-*.json`, `evidence/t1183-off-*.json`.

#### Cleanup
Removed the two department routes, deprecated the two cloned workflows and archived the two cloned agents. Afterwards the tenant has the original 12 workflow assignments, the tenant default is still `uat-gen-consultation`, and `casenote-finalization` is unchanged (v2 active, no `note` parameters). The two test consultations remain as synthetic records.

#### Things to know
- **A workflow keeps the agent version it was published with.** The UAT workflows pin `casenote-finalization` v1, so editing an existing agent only takes effect after the workflow is republished against the new agent version. The test used new agents so that this did not matter.
- **Ledger off does not remove `[Sn En]` / `[A1]` markers by itself.** Those come from the transcript, so they are controlled by the separate `citations` setting (decision OD-5 in the ticket).
- **Console, citations off:** the note text has no markers, but claim lines show a "No source found" chip. If the chip is not wanted when citations are off, that is a small follow-up (ticket step 8).
- Not covered: the live running note during a recording, and a light-theme view.
