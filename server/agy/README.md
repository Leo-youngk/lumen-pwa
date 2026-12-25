# Private official-ACP mode (optional)
The existing Worker stays on its original provider unless an operator explicitly sets
`LUMEN_BACKEND=antigravity`. This is a single-owner Lumen browser UI for **unmodified**
official Antigravity CLI, not an OpenAI-compatible inference proxy. Do not enable
it without an authorized account, a supported region and a private, authenticated
connection. Do not use a proxy to bypass regional or account limits. No fallback
to a paid API, automatic credit purchases, or shared Google account.

**If a working VPS integration already exists outside Git**, identify its owner,
version, actual route, auth and quota first. Do not overwrite it or start a second
service/port unconditionally. Use the following only when the isolated mode is needed.

1. Prepare Node 24+, the official `agy` binary, and an unprivileged **dedicated**
   account (not the account running any other agents). Install this checkout
   read-only for that user. Point the service at the small bundled workspace,
   never at a home directory or a project checkout with hooks or secrets. Isolate
   the service user's HOME, e.g. `/var/lib/lumen-private`, permissions 0700.
   Initialize login through the official CLI as that user (`agy acp --login`);
   do not export tokens, cookies or OAuth files to Lumen or the Worker.
2. On that **separate** profile, set `useG1Credits: false` and the following
   `permissions.deny` entries in `~/.gemini/antigravity-cli/settings.json`:
   `command(*)`, `read_file(*)`, `write_file(*)`, `mcp(*)`, `read_url(*)`,
   `execute_url(*)`. No shell hooks, global plugins, MCP config, custom tools,
   proxy, custom model provider or GCP pay-as-you-go project. Startup checks
   the critical fields and refuses root. The shipped `lumen-reader` main agent
   has no tools/default components. CLI started with sandbox, no telemetry, client
   advertises no fs/terminal capability, refuses all permission requests. Some
   third-party models may consequently be unavailable. This is not a claim of
   audited isolation for every future CLI build; pin/test the installed version.
3. Set a distinct, randomly generated **32+ character** `LUMEN_ACP_TOKEN`
   (never the user's provider token). Give it only to the private sidecar and
   Worker as a protected secret. Set `LUMEN_JOURNAL` to an absolute SQLite
   path on private local storage. The systemd example uses a separate port,
   owner, directories, memory cap and process group. It listens on loopback ONLY.
   Check the actual node/agy paths and free resources on the intended host.
   Configuring this unit is **not part of** a default Worker deploy.
4. Use a protected origin for this service (e.g. named Cloudflare Tunnel plus
   Access service-token policy). Worker vars: `LUMEN_ACP_ORIGIN` (exact HTTPS
   origin only) and explicit `LUMEN_BACKEND=antigravity`. Store
   `LUMEN_ACCESS_CLIENT_ID` / `LUMEN_ACCESS_CLIENT_SECRET` as secrets when using
   an Access service-token policy. Existing browser authentication
   (`APP_ACCESS_TOKEN`/HttpOnly session) is still required; the Worker drops browser
   auth, provider keys and custom endpoints when talking to this service. Existing
   client API profiles do not silently switch; use the server connection. Test
   locked-out anonymous access first, then authenticated catalog, answer, cancellation
   and reconnection in a disposable conversation. Never expose port 3214 publicly.
5. Rollback: restore previous Worker version/vars, disable only this dedicated
   service. Keep legacy KV, browser history and existing VPS services unchanged.
   Before upgrades, backup journal with SQLite online backup on private storage.
   Do not copy a live WAL-mode main DB file alone. Refuse a second journal writer.

**Lifetime & privacy.** Lumen stores bounded result events locally in SQLite
and streams them over authenticated SSE. The run continues independent of the
phone. Last seen sequence reconnects without resending or duplicate bytes. On
cold reopen replay only the saved run UUID. Each turn opens a fresh native
session, sends the app's one selected transcript **once**, without prior hidden
reasoning; it does not also load/replay the native history. This preserves local
branch semantics but does not reuse a native context cache or native session ID.
The official CLI may retain its own history; deleting a browser turn or expiring
events does not erase CLI history, Google data, or backups. The service stores
no original request payload; output history can still contain private material.
Bodies of terminal runs expire after 24 hours (hourly sweep), opaque idempotency
records after 30 days. After that, rely on the saved browser transcript. A crash
marks an unfinished run interrupted and preserves its committed prefix; it does
not start a new inference. A server restart is not a promise that the same model
turn can resume. A stop sends ACP cancellation; a stuck dedicated process is
terminated. Local stop is not proof the provider refunded quota.

**Limits.** One active run, 10 minute wall time, up to 1 Mi UTF-16 units output
and 1 MiB encoded request. Model IDs are discovered by opening an empty native
session (cached briefly), not by a charged prompt; an inactive model's effort
options may not be advertised until it becomes current. Empty discovery sessions
and ACP per-turn transcripts may remain in official history. No actual quota data
is synthesized from context-window usage. No web/terminal/attachment tools.
Transport error does not cause a duplicate call. If the auth provider/region
is unsupported, fix the authorized deployment rather than introducing an API fallback.

Primary references: [Google ACP](https://antigravity.google/docs/ide/extensions/acp/),
[Google main-agent profiles](https://antigravity.google/docs/subagents/),
[permissions](https://antigravity.google/docs/settings/), [credits](https://antigravity.google/docs/cli/credits/),
[terms §6](https://antigravity.google/terms/), [ACP config options](https://agentclientprotocol.com/protocol/v1/session-config-options),
[officially distributed binary](https://github.com/agentclientprotocol/registry/blob/main/antigravity-acp/agent.json).
