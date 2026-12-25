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

## Evidence for the December 25 candidate

- **Local:** TypeScript, unit suite, Vite production build and bundled Worker. No new npm runtime dependency. Existing EPUB, protocol, compaction and Markdown coverage remains in the suite.
- **Local components, fixture model:** on Chromium (390 px) and WebKit (440 px), a browser signs into the built Worker, submits a turn to the actual Node/SQLite/ACP adapter, closes after its first chunk, returns after completion and receives one answer with no resubmit. Explicit Stop on a second run produces one native cancellation notification. The native peer in this test is a fixture, not a paid account.
- **Local components, fixture content:** Independent identical interactive blocks retained distinct state after reopening; adjusting/reading them made no model request. Human-approved memory was edited/revoked/deleted and stopped appearing in subsequent requests. Source lookup sends only the submitted keywords and selecting a DOI edits a draft, not the conversation.
- **Search, not full text:** A real public Crossref bibliographic request returned publisher-deposited records; results can be irrelevant. Network failures remain visible. No external query was made with user data.
- **Not verified for release:** authenticated subscription inference, six spontaneous real-model answers, account quota, cloud deployment at the currently used URL, physical iPhone keyboard/lockscreen; no credentials guessed, no shared server changes. A healthy endpoint alone is not model verification. An unauthenticated official CLI handshake is not a signed-in test.

Optional browser tests after building: install Playwright Python + its browsers, then run `python tools/acceptance/transport.py . chromium 390` or `webkit 440`, and `python tools/acceptance/widget.py dist webkit 440`. `tools/acceptance/oracles.json` is the unexecuted blinded live-model rubric, not a transcript or evidence of real model performance.
