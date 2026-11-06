---
'@arcaai/vox': patch
---

The live transcript now belongs to one consultation (BUG-009). `audio.transcriptSegments`, `currentTranscript` and the in-flight interim are cleared when the session binds a different consultation or unbinds. Before, they were cleared only on a tenant switch or logout, so a revisit, or the next patient, showed the previous visit's lines. Refreshing the same consultation keeps them.
