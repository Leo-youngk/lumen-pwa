# Lumen release gates

Keep the existing Lumen UI, conversations, identifiers and settings compatible.
A passing build or a mock provider does not establish real-user model quality.

## Required before production activation

1. Record exact current Git revision, target hostname, running service/version,
   existing storage bindings and backup/rollback route. Do not treat the older
   Cloudflare Worker as a new VPS deployment without confirming the target.
2. Run typecheck, unit/integration tests, frontend and Worker builds. Review
   browser console and network failures in the actual entry point.
3. Use an isolated test account or conversation for regression tests. Never
   substitute a paid API or send historical private conversations to a new
   provider. Record actual generation provider, model and status.
4. Evaluate spontaneous answers, not prebuilt fixtures: mechanical principle
   (explicit assumptions), compound-interest parameters, philosophical thought
   experiment (no scoring of moral beliefs), psychology concept, multi-turn
   reasoning, a simple daily question. The last need not contain UI.
5. Verify shared local state, no model requests during passive interaction,
   state restoration after reload, safe failure/degradation for malformed UI,
   and no automatic actions embedded in generated content.
6. On mobile, check 375/390/430/440px; test typing Chinese with IME, keyboard
   resize, scroll anchoring, long messages and text selection, dark mode,
   component fullscreen, service worker updates. Browser emulation is not a
   physical iPhone test.
7. Disconnect network during generation, then reconnect, without generating
   a duplicate reply. Cancel explicitly and verify the provider stops. Restart
   the service during a test run; distinguish interrupted from completed.
8. Check memory opt-in, edits, deletion and relevance; retained facts must
   carry provenance; a lesson shown does not prove mastery.
9. Verify production version by fetching the live shell/build metadata,
   running a non-destructive smoke test, and comparing with the reviewed
   revision. Confirm old storage/resources and other VPS services unchanged.

Report each gate as **real production**, **real local**, **fixture**, **not
verified** or **failed**. Roll back to the previous known-good release if a
critical production regression appears. Preserve data; never revert user records
as a side effect of restoring application code.
