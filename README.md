# Paperclip Figma Bridge

[한국어](README.ko.md) · [Agent instructions and examples](skills/figma-bridge/SKILL.md)

Give a Paperclip agent access to Figma Design through an Antigravity CLI (`agy`) session you have already authenticated on the same computer. The agent can inspect a specific layer, draft an editable screen, and return a Figma link for review.

This independent, local MCP server is useful when Paperclip's isolated runtime cannot see the Figma connection in your usual CLI profile. The bridge runs as your local user. Paperclip receives a separate bridge token. Google and Figma sign-in stay with the CLI.

**Version 0.5.0** starts in read-only mode. It runs two independent jobs by default and queues conflicting requests to the same file.

[Install and upgrade managed files](MANAGED-FILES.md) · Start with `node setup.mjs --empty` if no file exists. File creation is disabled by default. Configure allowed destinations and agent access before enabling it.

## System architecture

[Full diagram and tool inputs and outputs](ARCHITECTURE.md) · [Editable StarUML project](docs/architecture.en.mdj) · [Compare versions offline](docs/bridge-architecture.html) · [Release checklist](AGENTS.md)

[![Current request, response and image paths](docs/architecture.en.svg)](ARCHITECTURE.md)

## Quick start

These commands assume macOS, Node.js 22.14 or newer, and a local Paperclip installation. The bridge uses Node's built-in modules. No package installation is required.

### 1. Check the local CLI

Run these commands as the user who will start the bridge.

```sh
node --version
agy --version
agy mcp list
```

Open `agy` interactively. Confirm the [Figma MCP server](https://developers.figma.com/docs/figma-mcp-server/) is connected and ask it to call `whoami`. Resolve any Google or Figma sign-in prompts there. An account check alone does not establish write access to a particular file.

### 2. Start in read-only mode

Create a dedicated Figma Design file for testing. Add a small frame with a text layer so you can check the result. Run the following from a private local directory.

```sh
git clone https://github.com/Jung-YongHan/paperclip-figma-bridge.git
cd paperclip-figma-bridge
node setup.mjs
node server.mjs
```

At the prompt, paste the test file's Design URL. Setup reserves the alias `test`, generates a private token in `local.config.json`, and preserves an existing configuration. To override settings, set the following environment variables **before the first setup**.

| Variable | Purpose |
| --- | --- |
| `AGY_PATH` | Absolute path to the local `agy` executable |
| `AGY_MODEL` | Optional model ID available to your signed-in CLI. Omit it to use the CLI default. |
| `BRIDGE_PORT` | Local port, defaults to `8849` |

Leave the server running. In a second terminal, enter the repository directory. First check the local server, then use a small frame's actual node ID in place of `12:34`. A Figma selection URL ending in `node-id=12-34` corresponds to `12:34`.

```sh
node verify.mjs
node verify.mjs --read 12:34
```

The first command checks local configuration and tool discovery without invoking the model. The second requests account information and node metadata through `agy`. Compare the response with your file. Remote calls can consume model and Figma quotas.

To check parallel reads, replace both IDs with small nodes in the same test file and run `node verify.mjs --parallel-read 12:34 12:35` while the bridge is idle. This requests two real reads. Look for `activeJobs 2` followed by two matching node IDs. A fast response may finish before the sample.

### 3. Connect Paperclip

Add a custom HTTP MCP server in Paperclip. Paperclip must be able to reach the same loopback interface as the bridge. A separate container or remote host has its own loopback interface.

| Field | Value |
| --- | --- |
| Name | `paperclip-figma-bridge` |
| Endpoint | `http://127.0.0.1:8849/mcp` or the port you selected |
| Authentication | Bearer token from setup |
| Access | Only trusted agents assigned to this work |

On macOS, copy the token directly to the clipboard, paste it into the connection's secret field, then clear the clipboard with `pbcopy < /dev/null`. Do not paste it into chat or an issue.

```sh
node setup.mjs token | pbcopy
```

Refresh tool discovery. Expect **9 tools**. Try this request in a new Paperclip task, substituting your node ID.

> Call `ping` and `files`, then call `peek` with `{"file":"test","nodeId":"12:34"}`. Save the job ID and poll `stat` every five seconds until it finishes. Report the node's name, size, and link. Make no changes.

After upgrading an existing connection, refresh tool discovery, confirm that `stat` accepts `imageMode` and update the [agent instructions](skills/figma-bridge/SKILL.md).

### 4. Enable draft editing when ready

Wait for the queue and active jobs to drain. Stop the foreground server with Control+C, restart it with writes enabled, and refresh the connection in Paperclip.

```sh
node server.mjs --drafts --concurrency 2
```

Expect **21 tools including one alias**. Existing registrations start read-only. New Design files follow administrator policy.

To make one **real change** to the test file, run the following once in the second terminal. It creates a uniquely named wireframe, reads it back, and requests a visual review. Open the returned link to confirm the editable layers. Each run creates another frame.

```sh
node verify.mjs --test-write
```

## Inspect a large frame

Replace the first ID with the target frame and the remaining IDs with known sections inside it. This read-only check runs `peek` and then `review` in the registered file. It exits unsuccessfully if either check is incomplete.

```sh
node verify.mjs --inspect test 12:34 12:35 12:36
```

Both tools accept `{"file":"test","nodeId":"12:34","sections":["12:35","12:36"]}`. Omit `sections` or supply 1–12 distinct IDs excluding the target. Use known IDs from Figma or `result.report.sectionIds` from an earlier job. For a comparison, `review` also accepts a different `compareId` in the same file.

`review` requests the full screenshot using `enableBase64Response` when supported. When a response is too large, the agent can inspect individual sections. Check `result.report` for `metadata` (`complete`, `summary`, `none`), `pixels` (`full`, `sections`, `none`) and `checkedSections`. Dimensions or a temporary image URL alone cannot establish a visual result. Section-only review leaves the overall layout unverified.

### When a response is too large

The bridge uses your existing Figma MCP connection through `agy --sandbox`. If the CLI saves a large `get_metadata`, `get_design_context` or `get_screenshot` response to disk, the bridge checks that it came from the current process and conversation, matches the file, node and tool, and resides in a private location. It skips unverifiable output. It never opens arbitrary files or downloads URLs from responses.

If the full result is unavailable, inspect known child sections. A `partial` result ends that read. Check `result.reasons` for missing evidence. If there is no usable evidence, the job can end as `failed`. A saved PNG alone does not prove the agent viewed it.

No separate Figma token is needed. The bridge uses `stream-json` to bind a saved response to its conversation and exact `.system_generated/steps/<index>/` directory. Recognized server names are `figma`, `figma-desktop`, `figma-mcp` and `figma-remote`. For a custom name, set `figmaServerName` in `local.config.json` to your trusted server name and restart the bridge.

In `--inspect` output, `recovery` shows matching calls (`matched`), files read (`files`), decoded structures and PNGs (`metadata` and `images`), confirmed native image views with observations (`viewed`) and rejected inputs (`rejected`). Inline results can succeed with zero files. Recovered structures retain IDs, hierarchy, types and bounds. They omit names and free text. A separate read-only viewer may inspect validated PNG copies in a private job directory. Cleanup removes those copies and leaves the CLI's own data untouched.

Run `node verify.mjs --inspect-brief test 12:34 12:35 12:36` with your actual alias and IDs for a compact diagnostic. This performs the same reads as `--inspect`. Use one command per check. The short output excludes job IDs, file keys, paths and design text.

If the separate metadata check already passed, run `node verify.mjs --review-brief test 12:34 12:35 12:36` instead. It submits one read-only `review` job and skips the separate `peek` job. The review still checks its own metadata. Check for `reported_completed`, `pixels=full` and, when requesting sections, `missing=[]`.

- The bridge checks the expected directory for this invocation independently of the notice wording. A repeated path, Markdown link or JSON wrapper may identify the same PNG. It never downloads preview URLs. Conflicting files, other conversations or steps, and permission denials block the read.
- `step_media` identifies a known filename without a full path. For a missing size-limited screenshot with no pointer, `step_result` may identify a PNG envelope in the same step’s `output.txt` if `media_0.png` is absent. The viewer checks the root and missing sections while retaining sections already reviewed inline.
- `step_text` and `step_png` refer to the exact step's `output.txt` and `media_0.png` when a size-limited response omits the pointer. The bridge matches the conversation, tool step, file and node before trying these names. It never searches sibling directories or transcripts.
- `media` identifies a PNG from an explicit media notice. `inline` identifies structured data in the tool event. `decoded` means the bridge parsed the data. `viewed` requires both a native image view and an observation.
- `missing` indicates an absent file, `denied` a permission refusal, `invalid_payload` unsupported or corrupt content, and `no_view` missing visual evidence. Keep your existing permission settings and avoid sharing raw responses.

### Check the image viewer

From the installed directory, run `node viewer-check.mjs` to test the viewer on a generated 390 × 844 image. It runs the configured Antigravity model and may consume quota. It does not submit a Figma job. `Viewer check · viewed` confirms the test image passed. A real review is still needed to verify the design.

The viewer receives absolute paths for this job’s temporary copies. For supported PNGs, six random digits appear in a separate strip below the design on each copy. The bridge checks that the native read completed for the matching path, the digits match, and the response includes a visual observation. The expected digits do not appear in the prompt or file names. The strip is absent from Figma and cached images. For small or unsupported PNGs without a strip, a recognized positive native image event and observation are required.

- `no_call` means the expected read was absent. `path_mismatch` indicates a different path. `other_tool` means a tool outside the approved viewer set was invoked.
- `denied` or `tool_error` indicates a failed read. Review only the specific permission or error.
- `proof_missing`, `proof_mismatch` and `no_observation` indicate missing digits, incorrect digits and insufficient visual evidence, respectively. An unverified image can leave the review partial.

### Open a review PNG in Paperclip

Use file mode only with trusted agents on the same Mac as the bridge. Other processes running as the same macOS user may also be able to read these files. The existing Figma MCP connection is sufficient.

1. Poll `stat` with the private `jobId` from the original `review` or `handoff` submission. Wait at least five seconds between polls. Stop when the job ends. For `reported_completed` or `partial`, check `result.imageNodes` for the target or reference.
2. Call `stat` with the same `jobId` and `imageMode: "file"` for a compact reply. Ordinary polls omit file paths. When `imageStatus` is `ready`, select only the entries in `imageFiles` whose `nodeId` matches the requested target or comparison node.
3. Use the provider’s image-capable `read_file` tool on each exact `path`. Do not use a shell, OCR, file searches or additional permissions. Mark direct inspection unverified if only paths or Base64 text appear.
4. Immediately after the attempt, even if reading failed, call `stat` with the same `jobId` and `imageMode: "release"`. Check that release removed the job’s cached images and temporary files. They cannot be retrieved again. Report the node IDs and observations. Omit job IDs, local paths, PNGs and Base64 data.

Clients that display MCP images can request `includeImages: true` on `stat` as an alternative. Omit `imageMode` on that call. The cache holds up to 8 MiB per job for up to five minutes from insertion. Retrieval does not extend the deadline. Eviction or a restart can remove images before `imageExpiresAt`.

Tool call history may persist after cleanup. These copies contain no viewer check digits. Only cached target and reference images are available. Keep the designer’s direct observations separate from the bridge’s `pixels`, `referencePixels` and `viewed` results. Section images alone cannot establish full-frame coverage.

## Files and assets

Reuse aliases from `files` first. Designers can use `create_file` or `register_file` under [administrator policy](MANAGED-FILES.md). Operators may also register files locally. The following commands prompt for two distinct Figma Design URLs.

```sh
node files.mjs add reference
node files.mjs add workspace --write
node files.mjs list
```

`reference` stays read-only. `workspace` accepts writes while `--drafts` is active. Use `node files.mjs remove workspace` to remove its local registration. This leaves the Figma file intact.

For images, register a trusted, static PNG, JPEG, or WebP up to 8 MiB. Registration saves a local copy with the original metadata. Remove sensitive metadata beforehand. The `place` tool uploads that copy to Figma when requested.

```sh
node assets.mjs add welcome "$HOME/Downloads/welcome.png"
node assets.mjs list
```

### Upload and verify one image

Call `place` with a registered alias. Omit `nodeId` for a new frame. To fill an empty, unlocked draft rectangle, pass its exact `nodeId` and `replaceFill: true`. Only empty or solid fills are eligible. Hidden, locked, populated and component-owned targets are rejected.

The bridge checks the [upload_assets](https://developers.figma.com/docs/figma-mcp-server/tools-and-prompts/#upload_assets) tool event against the current CLI session, file and requested node. It rechecks the registered digest and sends the image once over HTTPS to the single-use Figma endpoint. Allow outgoing HTTPS to `mcp.figma.com`. The transfer uses no additional Figma token, shell, web browser or redirects. The bridge excludes the signed URL and raw transfer body from job results. Keep the CLI's own conversation history private.

| Result | What to do |
| --- | --- |
| `uploadPhase=before_post` | The bridge sent no image bytes. Check the registered image, access, target, tool trace and `reason`. |
| `uploadPhase=post_unconfirmed` | Submission may have changed the file. Check `httpStatus` if available, pause writes and inspect the page for new layers and the target for a changed fill. |
| `uploadPhase=placed` | Figma returned an image hash and a placement node. Check `nodeId` and `visualCheck`. The value `reported_full` refers to the executor's report. For `unverified`, inspect the existing node with a read-only review. |

Unexpected reservation formats or endpoints stop the upload. Report the reason code without signed URLs or raw logs. Never resubmit an uncertain placement after upgrading.

### Check an upload that stopped before submission

Run `node scripts/check-upload.mjs` from the bridge root. The offline check reads local bridge settings, the global CLI server configuration and the three cached tool schemas. It prints configured modes and known parameter names only. It never runs the CLI, makes a reservation, sends bytes, writes configuration or opens past conversations. A cached schema does not prove which tool ran. Workspace or plugin settings may differ.

For `before_post` with `reason=unexpected_tool`, an optional `toolCheck` identifies the first rejected step. `file_read` indicates a file tool and does not identify the file. `server` means the wrapper did not match a trusted server. `parameters` and `arguments` indicate an invalid envelope. `event_shape`, `tool_failed` and `not_allowed` indicate an inconsistent event, an unsuccessful call or an unsupported tool. Older results do not have this field. A trace consisting only of recognized discovery or preflight calls now reports `missing_reservation`.

Antigravity may consult schema files during [lazy tool loading](https://antigravity.google/docs/mcp/#tool-loading-lazy-vs-eager). If this conflicts with the upload policy, review the existing Figma server entry. For approved tools only, set `tools.use_figma.eager` and `tools.upload_assets.eager` to `true` and consider `tools.get_metadata.eager` for a new frame. Preserve existing settings, filters and permissions. This is an optional CLI configuration change, not a retry. Keep the sandbox and the upload checks enabled. Never post raw logs or settings.

The optional setting applies to one existing Figma server shared by all projects using the global Antigravity CLI configuration. Run `node scripts/upload-tools.mjs` in the installation directory to inspect it. Append `--apply` to preload the three tools or `--restore` to undo the change. These commands preserve permission rules and tool filters. The rollback record contains edit positions, changed fragments and hashes only. Restoration stops if other settings changed. New CLI runs pick up the setting. None of these commands submits an upload.

For replacement the bridge explicitly supplies `fileKey`, `code` and `description` to `use_figma`. A missing description stops the check with `placeholder_description`. The user-facing `place` inputs stay the same.

### Regrade existing QA evidence

Run `node qa/regrade.mjs < report-input.json` to reconcile multiple comments from one verified assignment. The [offline checker](qa/README.md) retains earlier evidence, flags conflicts and never contacts Paperclip or resumes a task.

## How concurrent jobs work

Each bridge process defaults to **2 active jobs and 16 waiting jobs**. Each active job can launch a CLI process. Waiting jobs do not use CLI slots. Start small and check memory use and provider quotas before raising concurrency.

| CLI flag | Optional numeric field in local.config.json | Accepted values |
| --- | --- | --- |
| `--concurrency` | `maxConcurrent` | Positive integer |
| `--queue-size` | `maxQueued` | Non-negative integer. Zero rejects work that cannot start immediately, including file conflicts. |

New installations include both fields in `local.config.json`. To change the defaults, edit these numbers or add them to an older configuration. Keep the token and other settings intact. Use decimal integers within JavaScript’s safe integer range. Command-line flags override the corresponding saved values for one run. Wait for all jobs to finish, restart the server, and run `node probe.mjs` from another terminal to check the effective limits.

```sh
node server.mjs --drafts --concurrency 2 --queue-size 16
```

The limits apply to jobs, so a single agent can use multiple slots. Keep dependent tasks in sequence. A larger queue can increase wait time. If a client times out, check the original job ID before taking further action.

| Incoming requests | Behavior |
| --- | --- |
| Two reads for one file | Can run together when capacity is available |
| A read and a write for one file | The write gets exclusive access. Conflicting operations keep their order. |
| Two edits in separate files | Can run together when capacity is available |
| Two edits in the same file | Run in order, even if the nodes or pages differ |

`ping` reports `running`, `maxConcurrent`, `maxQueued`, `activeJobs`, and `queuedJobs`. Local calls remain available while remote jobs run. If the queue is full, wait for capacity before submitting new work.

Run `node probe.mjs --call jobs` to see active and queued jobs, their file aliases and positions in the queue. A file lock can leave a worker idle even with jobs queued. The list takes `offset` and `limit` (default 50, maximum 100). Follow `nextOffset` until it is null. Each page reflects the current queue.

Match `review` and `handoff` entries in `jobs` by the `queueRef` returned at submission. Keep the original `jobId` private for `stat` calls. It can grant access to cached images. The timestamps `submittedAt`, `startedAt` and `finishedAt` use UTC ISO 8601 strings when available. Update clients that previously read `finishedAt` as epoch milliseconds. While a job is `queued` or `running`, poll `stat` at least five seconds apart.

- `reported_completed` means the CLI reported success. Check `result.report.evidence`, the returned node link, and the design in Figma.
- For partial creation, reuse the original arguments for registration only. Unknown creation blocks replay.
- For reads, `partial` is a terminal result. Read `result.reasons` and the available evidence to see what is missing. Stop polling that job.
- `failed` or `cancelled` means the request did not complete successfully. Inspect any related changes before resubmitting.
- `outcome_unknown` means a write may have partially or fully landed. The bridge cancels queued writes to that file. New submissions can still be accepted. Pause edits and reconcile the actual file before sending anything else.

The bridge keeps up to 64 finished jobs for up to 30 minutes by default. If the combined active and waiting limits exceed 64, the history capacity grows to match their sum. Restarting loses queued work and ordinary status history. Creation records persist. A client timeout or a missing job record gives no assurance that a write was skipped. **Never retry a write automatically.** Wait for prerequisite results before scheduling dependent jobs. File ordering only covers this bridge process, so coordinate manual edits and other clients separately.

## Tool reference

| Scope | Tools | Purpose |
| --- | --- | --- |
| Local | `ping`, `files`, `assets`, `jobs`, `stat` | Inspect service state, aliases, and job results |
| Remote reads | `who`, `peek`, `review`, `handoff` | Check the account, inspect metadata, review a rendered screen, or prepare developer notes |
| Draft screens | `flow`, `wire`, `draft`, `revise` | Draw a flow in Figma Design, add a wireframe or polished screen, or revise a copy |
| Managed files | `create_file`, `register_file` / `reg_file` | Create at an approved destination or register an approved URL read-only |
| Local design system | `component`, `tokens` | Create components and variants or reuse matching variables and text styles |
| Interaction and edits | `proto`, `edit`, `place` | Add same-page prototype links, change exact text in place, or add an image and optionally replace a fill |

Lengths count Unicode code points. Titles allow 80 characters, `brief` for `draft`, `wire` and `revise` allows 2,400, and `review.focus` allows 600. If validation reports an oversized field, shorten it before submitting. Validation errors create no job.

### Editable flows

`flow` draws up to 24 steps and 48 arrows. Each step needs a unique `id` and a `label` of up to 100 characters. Each edge needs distinct `from` and `to` IDs and may have a label up to 48 characters.

- Step `kind` accepts `start`, `step` (default), `decision`, `exception` or `end`.
- Edge `kind` accepts `forward`, `exception` or `return`. Omit it for automatic routing.

The diagram separates the main path and side branches, draws decisions as diamonds, wraps labels and includes a color legend. Orthogonal arrows reuse free lanes to reduce crossings. Dense graphs can still cross. Arrows are editable Figma Design vectors. Adjust them manually after moving a card.

## Trust and troubleshooting

- Keep the endpoint on loopback. Agents sharing the token share the bridge's capabilities. Limit access in Paperclip and keep approved designs in files the authenticated user cannot edit.
- File aliases and argument checks constrain bridge requests. A model operates through `agy` with the access of your authenticated session. Use a dedicated profile and narrowly scoped files. Review results before publishing or handing them off.
- Local execution still sends requests to Google and Figma. Treat file content, images, prompts, and returned links as sensitive. Keep `local.config.json`, `local.files.json`, `work/`, and logs private.
- If `ping` succeeds but `who` fails, check the same user's interactive CLI login and Figma MCP permissions. For large files, inspect a small node with `peek` instead of requesting the whole page.
- If draft tools are missing, check `draftMode`, refresh Paperclip's tool list, then check the agent's permissions and the file's `writable` flag.

## Local tests

```sh
node --test test.mjs "*.test.mjs"
```

The suite uses temporary files and simulated provider responses. Run the live checks above separately to verify your own connection.

## License

[MIT](LICENSE)
