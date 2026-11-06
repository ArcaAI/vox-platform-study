# Agent Studio — BREN pre-summary (UI test, 2 synthetic notes)

- Run 1 `01a19aff-fe65-76b5-8759-0296a8d50bd7`: only the first form fields were filled, so the server refused it after 3.2 s with `INPUT_INVALID`. The panel showed only "The live trace is unavailable", so a tester cannot see the real reason (F-15, F-18). Screenshot 03.
- Run 2 `01a19b01-9b5d-757a-a917-f1ebb8b5a73f`: all fields filled. The server finished it (COMPLETED, 5.8 s, gemma-4-e2b-it-qat), but the panel still read "Not started", with Stop and a spinning Run, and 0 attempts (F-15). Screenshot 04.
- The form asks for every value twice, as `context.*` and `trigger.context.*`.
- GEN run `01a19b0e-53b9-7924-82bf-e6cf5451ea0a`: all fields filled, COMPLETED in 3.5 s on the server, panel stuck the same way. Screenshot 05.
