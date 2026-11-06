---
'@arcaai/vox': major
'@arcaai/vox-node': major
---

A note request on a locked consultation is now refused (BUG-009). `POST consultations/:id/summary/async` answers 409 `CONSULTATION_APPROVED` on an approved or approved-and-closed consultation and 409 `CONSULTATION_CLOSED` on one closed incomplete, in both trigger modes. It used to answer 201 and run a job whose note was discarded, because a signed note is never replaced.

**Breaking** (major: `docs/operations/versioning.md` section 1): a request that was accepted is now refused. A caller that wants a new note on a closed-incomplete consultation reopens it first. Neither SDK's API changes.
