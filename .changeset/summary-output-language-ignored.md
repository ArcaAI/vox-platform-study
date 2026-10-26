---
'@arcaai/vox-node': patch
'@arcaai/vox': patch
---

`generateSummary({ outputLanguage })` no longer sends `outputLanguage`. The gateway never accepted the field: `@arcaai/vox-node` got a 400 from `POST consultations/:id/summary/async`, and `@arcaai/vox` sent it inside `options`, where it was ignored. The note is written in the tenant's configured output language (TASK-1001). The option stays in the types, marked `@deprecated`, so existing callers still compile. `summaries.generateAsync` also strips it from a raw request.
