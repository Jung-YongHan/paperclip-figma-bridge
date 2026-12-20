# System architecture and data flow

[한국어](ARCHITECTURE.ko.md) · [Editable StarUML project](docs/architecture.en.mdj) · [Offline version comparison](docs/bridge-architecture.html) · [Release checklist](AGENTS.md)

## Current architecture · 0.5.0

Read the top row from left to right and follow the replies back to Paperclip. The lower rows show image inspection, placement and an independent QA process. Green marks additions, blue marks changes and amber marks constraints.

[![Full data flow for Paperclip, the local bridge, Antigravity and Figma](docs/architecture.en.svg)](docs/architecture.en.svg)

**Changes in 0.5.0** Two designer tools share the queue. A fixed MCP client reuses the local CLI OAuth session, checks the approved plan and saves the creation receipt before registration. General agent runs still prohibit file creation.

Open the HTML file locally to switch languages and compare two consecutive designs at the same scale. Each entry below also opens the full system for that version.

### Edit in StarUML

Download the [English model](docs/architecture.en.mdj) or the [Korean model](docs/architecture.ko.mdj) using **Download raw file**. Open it using **File → Open** in StarUML. Each file contains native model elements and editable diagrams.

1. **System architecture** shows the bridge boundary and component dependencies for the selected build. Arrows point toward the component in use.
2. **MCP tool contracts** groups all 21 tool entries into four interfaces. Select an operation to read its input and output documentation.
3. **Sequences** show polling, viewing a PNG, image placement and offline QA in execution order.
4. **Data flow** labels requests and results for image inspection and placement. Enable StarUML’s data flow diagram support for these three views.
5. **Earlier versions** contains a full component diagram per design. Select a version’s model for its problem, change, evidence and limits.

The two projects are generated. Save manual edits separately before running `npm run architecture`.

<details>
<summary>Detailed routes for requests, PNG inspection and offline QA</summary>

The [bridge](README.md) runs on the same computer as the authenticated Antigravity CLI. Solid arrows show how a tool request reaches Figma and how results return. Dotted arrows show the **0.4.6** upload route for `place`. The CLI obtains a single-use upload URL. The bridge sends the registered image directly to Figma and checks the receipt.

```mermaid
flowchart TD
    P["Paperclip agent"] -->|"Tool name and arguments"| B["Local MCP bridge"]
    B -->|"Scoped request"| A["Antigravity CLI"]
    A -->|"Authenticated tool call"| F["Figma MCP and Design file"]
    F -->|"Tool result or upload URL"| A
    A -->|"Events and report"| B
    B -->|"Local reply, job ID or stat result"| P
    B -.->|"0.4.6 · place · one HTTPS POST"| F
    F -.->|"Image hash and node ID"| B
```

### Inside the bridge

[The server](server.mjs) checks the local connection and [tool arguments](actions.mjs). Local queries return immediately. Every accepted remote call gets a `jobId` even if it must wait. The [queue](queue.mjs) defaults to two active jobs and 16 waiting jobs. Reads may overlap. A write holds exclusive access to its file within this process.

```mermaid
flowchart TD
    I["MCP request"] --> G["Check token and schema"]
    G -->|"ping · files · assets"| L["Health, limits and aliases"]
    G -->|"jobs · stat"| J["Live queue and status"]
    G -->|"Remote call"| T["Check applicable permissions"]
    T -->|"Accepted"| Q["Check capacity and file locks"]
    Q -->|"Waiting or active"| J
    Q -->|"Ready to run"| R["Select operation"]
    R -->|"Node reads"| N["Inspect via CLI"]
    R -->|"Other calls"| W["CLI lookup or edit"]
    R -->|"create_file or register_file"| M["Alias and capacity lock"]
    M -->|"Creation only"| H["whoami and allowed plan / project"]
    H -->|"Commit requestId before POST"| C["create_new_file once"]
    C -->|"No reliable key"| X["outcome_unknown blocks replay"]
    C -->|"Save file_key"| D1["Durable receipt"]
    M -->|"Approved URL or saved receipt"| D1
    D1 -->|"Verify editor and metadata"| E["Atomic registry and backup"]
    E -->|"files and stat"| J
    R -->|"place"| K["Check required fields and empty rectangle for replacement"]
    K -->|"Approved tools · optional eager"| U["CLI upload reservation"]
    K -->|"Rejected tool event"| Y
    N -->|"Inline result"| V["Assess read coverage"]
    N -->|"Large result"| S["Check run, file, node and step"]
    S -->|"Decoded metadata"| V
    S -->|"Recovered PNG"| D["Viewer checks a copy"]
    D -->|"Observed pixels"| V
    U -->|"Single-use URL"| H["Check scope, URL and digest"]
    IMG["Registered image bytes"] --> H
    H -->|"Validated"| F["0.4.6 · POST to Figma once"]
    F -->|"Hash and node verified"| C["Read-only review of placed node"]
    F -->|"HTTP 200, hash without recognized node"| R["Check page, target or single addition and image fill"]
    R -->|"Exact match"| C
    R -->|"Missing or conflicting proof"| Y
    H -->|"before_post"| Y["uploadPhase · visualCheck · toolCheck"]
    F -->|"post_unconfirmed"| Y
    C -->|"placed"| Y
    Y --> O["Job history"]
    W -->|"CLI report"| O
    V -->|"Coverage and warnings"| O
    O -->|"stat"| Z["Job status and result"]
    V -->|"review · handoff"| K["Job image cache"]
```

| Route | Tools | Input and output |
| --- | --- | --- |
| Local | `ping`, `files`, `assets`, `jobs`, `stat` | Health, aliases, queue positions or job details. Poll `stat` with the original `jobId` at least five seconds apart while queued or running. |
| Lookup | `who`, `peek` without a node | The CLI checks Figma identity or returns a file overview. `who` needs no file. |
| Node read | `peek`, `review`, `handoff` | A node ID selects [inspection](inspect.mjs). The report distinguishes metadata, image coverage and checked sections. A `partial` read has ended with gaps. |
| Edit | `draft`, `wire`, `revise`, `edit`, `flow`, `component`, `tokens`, `proto` | Draft mode and a writable target are required. The [CLI report](execution.mjs) describes the change. Check the resulting design separately. |
| Image placement | `place` | A [registered asset](assets.mjs) goes into a new frame or an eligible rectangle. The [upload result](upload.mjs) separates placement from visual verification. |

**Uncertain writes** — A `post_unconfirmed` upload may have changed the file. An `outcome_unknown` write cancels queued writes to the same file. Inspect the page and target before any further edits. Never replay the upload to verify it.

### How the agent opens a PNG

[Recovery](spill.mjs) checks the current job before decoding saved responses. The [viewer](viewer.mjs) inspects copies. A trusted agent on the same computer can request a [temporary PNG](preview.mjs) for a cached target or reference from `review` or `handoff`. Use the matching path only and request release even if viewing fails. Cache entries expire within five minutes. The internal review performed by `place` exposes no preview.

```mermaid
flowchart TD
    K["Cached target or reference PNG"] --> Q["stat · check job and file"]
    Q -->|"includeImages"| M["MCP image blocks"]
    Q -->|"imageMode=file"| T["Temporary path for the node"]
    T -->|"read_file"| P["Paperclip agent"]
    P -->|"stat · imageMode=release"| X["Clear files and cache"]
    K -->|"Expiry or eviction"| X
    X -->|"On release"| Z["released / cleanup_failed"]
```

### Offline QA for one assignment · 0.4.6

The [offline checker](qa/README.md) runs separately. It takes one exported assignment on standard input and writes a JSON summary to standard output. It cannot authenticate the export, open Figma, resume a job or grant approval.

```mermaid
flowchart TD
    E["Task, rubric and all comments"] --> Q["qa/regrade.mjs"]
    Q -->|"Valid input"| T["Order assignee comments by time"]
    Q -->|"Invalid input"| X["Exit 1 · input error"]
    T --> R["Latest result per check and source"]
    T --> W["Earlier failures, stops and conflicts"]
    T --> U["Upload and visual warnings"]
    R --> S["Check completion and signoff"]
    W --> S
    U --> S
    S -->|"Complete and consistent"| C["0 · reported_complete"]
    S -->|"Gaps or warnings"| N["2 · needs_review"]
```

</details>

## Inputs and outputs for all 21 tools

Nine tools are available by default. Draft mode adds nine Design writes and two file operations and a short registration alias. Design writes require writable access. Use an explicit file alias.

### Local calls · immediate results

Read the JSON string in `content[0].text`. A dash means the tool takes no arguments in that column.

| Tool | Required | Optional | Output |
| --- | --- | --- | --- |
| `ping` | — | — | `service`, `version`, `draftMode`, `running`, `activeJobs`, `queuedJobs`, `maxConcurrent`, `maxQueued`, `message`. Checks the bridge only. |
| `files` | — | — | Bridge scope, alias, name, editorType, default, writable, status, registeredAt and operations. |
| `assets` | — | — | `assets[]` with `name`, `mime`, `bytes` (size), `sha256`. Paths and contents stay private. |
| `jobs` | — | `offset` ≥ 0, `limit` 1–100 | `activeJobs`, `queuedJobs`, `total`, `offset`, `limit`, `items[]`, `nextOffset`. Defaults are 0 and 50. Stop at `null`. |
| `stat` | `jobId` | `includeImages` or `imageMode` | Job state and final `result` when available. Image modes are described below. |

### Figma reads · results via stat

| Tool | Required | Optional | Reported result |
| --- | --- | --- | --- |
| `who` | — | — | Figma authentication, plan and seat without personal identifiers. |
| `peek` | — | `file`, `nodeId`, `sections` | File overview with page names and IDs or node metadata, dimensions and child IDs. |
| `review` | `nodeId` | `file`, `sections`, `compareId`, `platform`, `focus` | Visual findings, layer evidence, coverage and optional reference comparison. |
| `handoff` | `nodeId` | `file`, `platform` | Markdown specifications in `evidence` covering layout, tokens, interactions, acceptance checks and open questions. |

`sections` requires `nodeId` and accepts 1–12 distinct known descendants. Exclude the target itself. `compareId` must identify another node in the same file. `platform` accepts `web`, `ios`, `android` or `all`. `focus` allows up to 600 Unicode code points.

### Figma writes · results via stat

| Tool | Required | Optional | Reported result |
| --- | --- | --- | --- |
| `draft` | `title`, `width`, `height`, `brief` | `file` | New editable high-fidelity frame and any discovered `sectionIds`. |
| `wire` | `title`, `width`, `height`, `brief` | `file` | New Auto Layout wireframe and any discovered `sectionIds`. |
| `revise` | `nodeId`, `title`, `brief` | `file` | Link to the revised copy. The original frame is preserved. |
| `edit` | `nodeId`, `before`, `after` | `file` | Exact text replacement in one unlocked text node. |
| `flow` | `title`, `steps` | `file`, `edges` | Editable diagram with step and connector evidence. |
| `component` | `title`, `variants` | `file`, `property` | Local component from one copied frame or a variant set from several copies. |
| `tokens` | `collection` and at least one entry | `file`, `colors`, `spacing`, `textStyles` | Created or reused local variables and text styles. Conflicting values are refused. |
| `proto` | `links` | `file` | Added same-page prototype links. Verify actual playback separately. |
| `place` | `asset` | `file`, `nodeId`, `replaceFill` | Placement receipt for a new frame or an empty rectangle, with a separate visual check. Optional `reason` and `toolCheck` on preflight failure. An unrecognized receipt includes `receiptCheck` and remains `post_unconfirmed`. Optional `placementProof` identifies confirmation by readback. An incomplete verification may include a fixed `readbackCheck` code. |

**Input constraints**

- Use a single-line `title` or `collection` of up to 80 code points. `brief` allows 2,400. Screen dimensions are integers with `width` 240–2,560 and `height` 240–3,000. `before` must match the current text, differ from `after` and each allows 1,000 code points.
- `steps` takes 1–24 objects with unique `id`, `label` and optional `kind` (`start`, `step`, `decision`, `exception`, `end`). Each of up to 48 `edges` connects distinct step IDs in `from` and `to`, with optional `label` and `kind` (`forward`, `exception`, `return`).
- `variants` takes 1–12 pairs of `nodeId` and `value`. Both must be unique across the set. `property` defaults to `State`.
- Each entry in `colors` (up to 48) and `spacing` (up to 40) needs `name` and `value` (`#RRGGBB` or 0–4,096 respectively). Each of up to 20 `textStyles` needs `name`, `family`, `style`, `size` (1–512) and `lineHeight` (1–1,024).
- Each of 1–24 `links` needs distinct `from` and `to` node IDs, `trigger` (`click` or `hover`) and `transition` (`instant`, `dissolve`, `smart`). Use each source and trigger pair once. Existing triggers are preserved.
- `asset` names a registered static PNG, JPEG or WebP up to 8 MiB. Omit both target fields for a new frame. To fill an unlocked empty rectangle, pass its `nodeId` together with `replaceFill: true`.

### Queue and terminal states

An accepted call returns `jobId`, `operation`, `status`, `submittedAt`, `pollWith: "stat"`, `pollAfterSeconds: 5` and `file` except for `who`. Poll the same ID at least five seconds apart. `review` and `handoff` also return a public `queueRef`. Their `jobs` rows show only that reference in place of the private `jobId`.

The defaults allow two running and sixteen waiting jobs. Reads may overlap. A write excludes other operations on the same file while independent files can proceed. `jobs` lists active jobs first and waiting jobs next. Timestamps use ISO 8601 UTC.

| `status` | Meaning and next action |
| --- | --- |
| `queued` | Accepted and waiting. `stat` and `jobs` expose a one-based `queuePosition`. |
| `running` | Execution started at `startedAt`. Continue polling. |
| `reported_completed` | `result.ok: true`. Check the evidence and actual output before acceptance. |
| `partial` | Read ended with incomplete coverage. Record the verified scope and missing sections. |
| `failed` | Inspect `result.message` and any `reasons` or `report`. |
| `outcome_unknown` | A write may have taken effect. Waiting writes to that file are cancelled. Inspect the target before any further edit. |
| `cancelled` | Waiting job was cancelled. Hold dependent work. |

Stop polling at any terminal state. Read `finishedAt` and `result`. Completed jobs are kept in memory for up to 30 minutes, subject to the history limit and process lifetime. A rejected call, full queue that cannot start the request, or unknown or expired ID returns `isError: true` with `error` in the JSON text. A submission rejected before acceptance has no job ID. Never automatically repeat a write after an error, timeout or lost response.

### Evidence, PNG access and upload status

- When present, `result.report` carries `outcome` (`completed`, `blocked`, `failed`), `tools`, `evidence` and `figmaUrl`. IDs and counts may appear in the evidence text. Use the job's `status` for the final decision.
- Node reads can report `metadata` (`complete`, `summary`, `none`), `sectionIds`, `attemptedSections` and `checkedSections`. Visual reads add `pixels` (`full`, `sections`, `none`) and `referencePixels` when comparing. Recovery can add `result.structure`, `recovery`, `recoveryDetails` and `warnings`.
- For a `reported_completed` or `partial` review or handoff with `result.imageNodes`, choose one transport per `stat` call. `includeImages: true` appends cached MCP image blocks when available. A lost cache can yield `imagesUnavailable: true`. Only actual image viewing confirms direct inspection.
- `imageMode: "file"` returns a separate `jobId`, `status`, `imageStatus` response. On `ready`, open only the matching `imageFiles[].path` with `read_file` on the same trusted host. The cache may expire before `imageExpiresAt` and lasts at most five minutes. Immediately call `imageMode: "release"` even if viewing fails. Check for `released` or `cleanup_failed`. Other statuses include `pending` and `unavailable`. Keep paths, job IDs and image data private.
- For `place`, `result.uploadPhase` distinguishes `before_post` (no image POST), `post_unconfirmed` (possible change, inspect without resubmitting) and `placed` (receipt with `nodeId`). Failures may include `reason` and `httpStatus`. A receipt can still carry `visualCheck: "unverified"`. `reported_full` requires a successful review of that node with complete metadata and full screenshot evidence. The optional `placementProof=post_and_readback` requires HTTP 200, one SHA-1 or SHA-256 matching the submitted bytes, an unchanged SHA-256 registration and an independent matching Figma image fill. On macOS, a new frame requires at most 511 prior top-level nodes and exactly one addition on the same page in unchanged sibling order. An unavailable inventory stops before POST. For replacement the exact prechecked rectangle and page must match. Every read needs one matching pre-tool hook and completed CLI event in the same session. Temporary hook files are removed after each read. Windows uses direct receipts only. A missing node never triggers a second POST. If reconciliation fails, `readbackCheck` distinguishes scope, receipt shape, digest, registration, read and node mismatches.

### File jobs · draft mode

| Tool | Required | Optional | Output |
| --- | --- | --- | --- |
| `create_file` | `alias` `name` `requestId` | `editorType` `target` | Job. Poll for alias, URL and registration, partial receipt or unknown outcome. |
| `reg_file` | `alias` `url` | — | Short alias for the same register_file job. |
| `register_file` | `alias` `url` | — | Job. Poll for verified read-only registration. |

The fixed client loads official skill resources and sends only validated MCP requests to the official endpoint. SQLite serializes registry changes across processes. A missing reply leaves a permanent send record. A confirmed key allows registration-only repair. Back up both stores together. Legacy names fall back to aliases and timestamps can be null. A successful non-mutating plugin probe cannot guarantee future edit access. [Policy and recovery](MANAGED-FILES.md).

# Design history by version


## 0.5.0 · Managed files and durable creation receipts

<details>
<summary>Full architecture · 0.5.0</summary>

![Full architecture · 0.5.0](docs/history/0.5.0.en.svg)

</details>

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant S as SQLite + JSON
    participant F as Figma MCP
    P->>B: create_file or approved register_file
    B->>F: whoami for new files
    F-->>B: plan key and seat
    B->>S: reserve alias and requestId
    opt New authorized request
        B->>F: create_new_file once
        F-->>B: file_key and URL or missing reply
        B->>S: persist key or block unknown outcome
    end
    B->>F: verify metadata for known key
    F-->>B: editor and access
    B->>S: replace registry with backup
    B-->>P: stat and files
```

- **Problem** Designers needed an operator for every new file and a lost reply could cause duplicates.
- **Change** Pin plan and project, reserve each request, persist receipts and register verified keys. Reuse the existing queue and CLI OAuth.
- **Evidence** Fixtures cover concurrent creation, duplicate IDs, registration faults and lost replies. Two live Design files passed plan checks, automatic registration, editing, PNG inspection and restart checks. Re-registering one file confirmed read-only enforcement and immediate access. Supplying toolSummary to the CLI readback verified a new frame and its image hash without another upload.
- **Limits** Public creation starts disabled. Live checks used plan drafts in Design only. Existing files require approval or history. FigJam and Slides support file-level peek only.

## 0.4.7 · Check the replacement request and distinguish rejected tool events

<details>
<summary>Full architecture · 0.4.7</summary>

![Full architecture · 0.4.7](docs/history/0.4.7.en.svg)

</details>

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    P->>B: place · asset alias and target
    opt New frame on macOS
        B->>A: Read top-level node IDs before reservation
        A->>F: use_figma
        F-->>A: Page and ordered IDs
        A-->>B: Verified inventory
    end
    B->>A: Use existing authentication and tools
    opt Replace an existing rectangle
        A->>F: use_figma · fileKey, code, description
        F-->>A: Eligible node and page
    end
    A->>F: If permitted, call upload_assets once
    F-->>A: Reservation result
    A-->>B: Tool events and reservation result
    alt Checks fail
        B-->>P: before_post · reason and optional toolCheck
    else Reservation and target verified
        B->>F: Submit image once
        F-->>B: Placement result
        opt HTTP 200 with hash and no recognized node
            B->>A: Run a guarded read of the target or unique addition
            A->>F: use_figma with exact arguments
            F-->>A: Node, page and image hash
            A-->>B: Correlate hook, session and tool response
        end
        B-->>P: uploadPhase, visual status or optional receiptCheck
    end
```

- **Problem** A schema read during lazy loading can stop a reservation. The prompt omitted the required description for the replacement check, and multiple failures shared one error. A hash alone does not identify a node.
- **Change** Operators can preload three existing tools. The bridge supplies a description for the replacement check and distinguishes rejected events before submission and identifies invalid receipts with fixed codes after submission. A separate guarded read can supply the missing identifier.
- **Evidence** Simulated wrapped and direct calls exercise required arguments, rejection of file tools, reversible settings and failure reporting. Receipt fixtures verify one POST, fixed diagnostics and response redaction. Fixtures reject extra siblings, stale targets and mismatched sessions. On macOS, two isolated live placements using a fresh PNG returned placed and post_and_readback. An independent reviewer opened both previews, verified the content and proportions, and released the files. The CLI truncates long code in the event stream, so each query is bounded at 512 characters.
- **Limits** The optional setting affects the global CLI. A cache cannot identify the cause of an earlier failure. Earlier unconfirmed jobs retain their original status. A new test cannot certify a historical response. Missing or contradictory evidence leaves the write unconfirmed.

## 0.4.6 · Transfer image bytes and preserve earlier QA evidence

<details>
<summary>Full architecture · 0.4.6</summary>

![Full architecture · 0.4.6](docs/history/0.4.6.en.svg)

</details>

### Upload ownership

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    Note over P,F: Before
    B-->>A: Stage the file and ask the CLI to upload
    A-->>F: No confirmed byte transfer
    Note over P,F: After
    P->>B: Place a registered image
    B->>A: Request a reservation
    A->>F: Call upload_assets once
    F->>A: Issue a single-use URL
    A->>B: Return the tool event
    B->>B: Check scope, endpoint and image digest
    B->>F: Send the bytes exactly once
    F->>B: Return the node ID and image hash
    B->>A: Request a separate visual check
```

### Offline QA

```mermaid
sequenceDiagram
    participant E as JSON
    participant Q as Reader
    participant C as Checks
    participant R as Report
    Note over E,R: Before
    E-->>Q: Read only the last comment
    Q-->>R: Earlier checks can disappear
    Note over E,R: After
    E->>Q: Read one assignment from JSON
    Q->>C: Match assignee and order evidence
    C->>C: Retain failures and flag conflicts
    C->>R: Report checks without dispatching jobs
```

- **Problem** The CLI received a local image path and instructions to upload it. An `upload_assets` reservation alone did not confirm transfer of the image bytes. In a separate reporting workflow, reading only the latest comment could hide earlier checks.
- **Change** [Upload handling](upload.mjs) separates the CLI reservation from a single HTTPS transfer by the bridge. The bridge checks the tool event, session, file, target and endpoint, then rechecks the registered image digest. The [offline checker](qa/regrade.mjs) retains earlier checks from the same assignee, records each source position and flags conflicts.
- **Evidence** [Upload tests](upload.test.mjs) simulate the CLI and HTTPS endpoint, including interrupted transfers and a confirmed placement with an incomplete visual check. [QA tests](qa/regrade.test.mjs) cover supplemental comments, conflicting IDs, prior stop signals and uncertain uploads.
- **Limits** A placement receipt confirms an image hash and node ID. Check `visualCheck` separately. A simulated transfer cannot establish that a live upload succeeded. The checker cannot authenticate its input, inspect the canvas or resume work.

<details>
<summary>Detailed upload and failure paths</summary>

### Image placement before and after 0.4.6

```mermaid
sequenceDiagram
    participant P as Paperclip agent
    participant B as Local bridge
    participant A as Antigravity CLI
    participant F as Figma
    Note over P,F: Earlier path
    P->>B: Request placement by asset name
    B->>A: Stage a local image and request upload
    A->>F: Request an upload reservation
    F-->>A: Return a single-use URL
    Note over B,F: No bridge step transferred the bytes
    A-->>B: Report a blocked or uncertain operation
    B-->>P: Return the job result on stat
    Note over P,F: Version 0.4.6
    P->>B: Request placement by asset name
    B->>A: Reserve one upload for the registered file
    opt Replace an eligible rectangle fill
        A->>F: Check the exact target without editing it
        F-->>A: Return the eligible node and page
    end
    A->>F: Call upload_assets once
    F-->>A: Return a single-use URL
    A-->>B: Supply the scoped tool event
    alt Reservation or asset check fails
        B-->>P: before_post / no image bytes sent
    else Checks pass
        B->>F: POST the registered image once
        alt Missing or inconsistent receipt
            B-->>P: post_unconfirmed / pause writes and inspect
        else Receipt identifies the placement
            F-->>B: Return the image hash and node ID
            B->>A: Request a read-only review of that node
            A->>F: Read metadata and screenshot
            F-->>A: Return available evidence
            A-->>B: Report visual coverage
            B-->>P: placed / reported_full or unverified
        end
    end
```

For `post_unconfirmed`, inspect the page for a new layer and the target for a changed fill. Do not send the image again. For `placed` with `visualCheck=unverified`, review the existing node. The bridge does not follow redirects or include the signed URL in job results.

</details>

## 0.4.5 · Let an agent inspect a cached PNG

<details>
<summary>Full architecture · 0.4.5</summary>

![Full architecture · 0.4.5](docs/history/0.4.5.en.svg)

</details>

### Direct PNG viewing

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    Note over P,F: Before
    B-->>P: Client displays Base64 text
    Note over P,F: After
    P->>B: Request a preview for this job
    B->>P: Return the matching PNG path
    P->>P: Open with read_file on the same host
    P->>B: Release the temporary copy
```

- **Problem** A client could display an MCP image as Base64 text, leaving the agent unable to see the pixels even after the bridge viewer had inspected them.
- **Change** [Preview handling](preview.mjs) provides temporary target and reference PNGs on demand. For `review` and `handoff`, `jobs` exposes a `queueRef`. The submitting agent uses its private `jobId` for `stat` with `imageMode=file`, opens the matching path with `read_file`, then requests `imageMode=release`.
- **Evidence** [Recovery tests](recovery.test.mjs) check concurrent jobs, reference images, exclusion of incidental sections and invalidation after a file alias changes. [Preview tests](preview.test.mjs) cover file cleanup.
- **Limits** File mode requires a trusted agent on the same host. Processes sharing the local account may see the files. Cache entries last at most five minutes and may disappear sooner. Record direct viewing and release separately.

## 0.4.4 · Verify that the viewer opened the image

<details>
<summary>Full architecture · 0.4.4</summary>

![Full architecture · 0.4.4](docs/history/0.4.4.en.svg)

</details>

### Viewer proof

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    Note over P,F: Before
    B-->>B: Image decoded but viewing unverified
    Note over P,F: After
    B->>B: Add a check strip to a preview copy
    B->>A: Ask the viewer to inspect the copy
    A->>B: Return digits and visual observations
    B->>P: Report visual coverage
```

- **Problem** Recovering PNG bytes could leave the viewer with no usable evidence that it had opened the right image.
- **Change** The [viewer](viewer.mjs) uses an exact path for each temporary copy. For supported PNGs, it appends six random digits below the design and checks the response against those digits, the native read event and a visual observation. The source and cached PNGs stay unchanged.
- **Evidence** [Viewer tests](viewer.test.mjs) exercise the temporary copies. [The standalone check](viewer-check.mjs) runs the configured viewer against a generated image without touching a Figma file.
- **Limits** A successful standalone check covers the viewer only. Images without a check strip still need a recognized native image event and an observation. Direct viewing by the Paperclip agent is a separate question.

## 0.4.3 · Recover more screenshot formats

<details>
<summary>Full architecture · 0.4.3</summary>

![Full architecture · 0.4.3](docs/history/0.4.3.en.svg)

</details>

### Screenshot recovery

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    Note over P,F: Before
    A-->>B: Unrecognized media notice
    Note over P,F: After
    A->>B: Match media to the exact tool step
    B->>B: Deduplicate paths and decode PNG
    B->>P: Distinguish decoded images from views
```

- **Problem** Wording changes, repeated paths and links alongside a local file reference could prevent a valid screenshot from being recognized.
- **Change** [Tool-event parsing](spill.mjs) checks references against the exact execution step. [Inspection](inspect.mjs) retains sections already reviewed inline and directs the viewer to the root and missing sections. The `--review-brief` option skips the separate metadata job.
- **Evidence** [Parser tests](spill.test.mjs) cover repeated and conflicting references. [Recovery tests](recovery.test.mjs) preserve verified sections even when the viewer cannot confirm the full frame.
- **Limits** A `decoded` image can still have no confirmed view. The bridge rejects ambiguous references and does not fetch preview links.

## 0.4.2 · Recognize saved media and shorten diagnostics

<details>
<summary>Full architecture · 0.4.2</summary>

![Full architecture · 0.4.2](docs/history/0.4.2.en.svg)

</details>

### Layer metadata

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    Note over P,F: Before
    A-->>B: Tool event without a usable path
    Note over P,F: After
    A->>B: Return the storage notice
    B->>B: Check the scoped step directory
    B->>P: Report metadata and pixels separately
```

- **Problem** The CLI could return a bracketed media notice or omit the path when it saved an oversized result.
- **Change** [Recovery](spill.mjs) recognizes known media names and checks the expected step directory when a size-limited response has no pointer. [Verification](verify.mjs) adds `--inspect-brief` for compact metadata and screenshot diagnostics.
- **Evidence** [Parser tests](spill.test.mjs) cover missing pointers, bracketed notices and isolation between concurrent jobs. [Verification tests](verify.test.mjs) check the fields exposed in brief output.
- **Limits** A matching tool event only identifies a candidate. The file must still pass scope and content checks. Complete metadata can coexist with a partial screenshot review.

# Earlier design history

These entries describe predecessor builds that informed the public bridge. Their version numbers identify design milestones and do not imply corresponding public releases or Git tags. Historical module names may no longer exist in this repository.

## 0.4.1 · Recover responses from the current CLI run

<details>
<summary>Full architecture · 0.4.1</summary>

![Full architecture · 0.4.1](docs/history/0.4.1.en.svg)

</details>

### Scoped recovery

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    Note over P,F: Before
    B-->>F: Optional REST read needs another token
    Note over P,F: After
    A->>B: Stream events for this conversation
    B->>B: Validate file, node, tool and path
    B->>B: Read only a verified response
```

- **Problem** Oversized MCP responses could be saved to disk outside the inline reply. The optional REST fallback required a separate Figma credential.
- **Change** The bridge removed the REST fallback and separate capture utility. It began using CLI events in `spill.mjs` to identify the conversation, tool, file, node and step. `spill-file.mjs` checks the local file and `payload.mjs` decodes eligible results.
- **Evidence** The predecessor package includes recovery, file isolation and payload tests. The recovery counters distinguish matched events, accepted files, decoded images and confirmed views.
- **Limits** Some CLI notices still went unrecognized. Matching a tool event could yield zero accepted files.

## 0.4.0 · Describe partial reads and expose the queue

<details>
<summary>Full architecture · 0.4.0</summary>

![Full architecture · 0.4.0](docs/history/0.4.0.en.svg)

</details>

### Section reads

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    Note over P,F: Before
    F-->>A: Full response exceeds the inline limit
    Note over P,F: After
    P->>B: Supply known child IDs
    B->>A: Request smaller sections
    A->>F: Read each section
    B->>P: Report partial coverage and missing IDs
```

- **Problem** Large frames could exceed inline response limits. Agents also needed to distinguish waiting work from running work and to trace return paths in flow diagrams.
- **Change** `inspect.mjs` added section checks and terminal `partial` results. `actions.mjs` exposed `jobs` as the eighteenth tool in draft mode and added `stat.includeImages`. `queue.mjs` standardized timestamps. `recipe.mjs` separated forward paths, exception branches and return routes. An optional REST reader supplemented the default MCP path.
- **Evidence** The inspection and queue tests cover missing sections, waiting positions and completion timestamps. The flow tests check connector routing.
- **Limits** Reviewing every requested section still leaves the full composition unverified when the entire screenshot is unavailable. The optional REST reader existed only in this predecessor build.

## 0.3.1 · Make both queue limits configurable

<details>
<summary>Full architecture · 0.3.1</summary>

![Full architecture · 0.3.1](docs/history/0.3.1.en.svg)

</details>

### Queue limits

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    Note over P,F: Before
    B-->>B: CLI concurrency capped at four
    Note over P,F: After
    B->>B: Set both active and waiting limits
    P->>B: Read settings with ping
    B->>A: Schedule within the configured limits
```

- **Problem** The first queue imposed fixed ceilings and only exposed concurrency on the command line.
- **Change** `server.mjs` and `queue.mjs` accepted both limits from configuration or CLI flags. Each running job gained its own cancellation controller. History capacity increased with the configured batch size.
- **Evidence** The concurrency tests cover custom limits and a zero-length queue. The parallel read check can show two overlapping reads.
- **Limits** The limits count jobs. One agent may occupy both slots. Increasing capacity cannot override a same-file conflict.

## 0.3.0 · Schedule independent jobs

<details>
<summary>Full architecture · 0.3.0</summary>

![Full architecture · 0.3.0](docs/history/0.3.0.en.svg)

</details>

### Job scheduling

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    Note over P,F: Before
    P-->>B: Reject a second job while busy
    Note over P,F: After
    P->>B: Accept independent submissions
    B->>B: Queue conflicting work for the same file
    B->>A: Run two independent jobs by default
```

- **Problem** A single active job prevented a second designer from submitting even an independent read.
- **Change** `queue.mjs` introduced two active slots and 16 waiting positions by default. Independent reads and writes to different files could overlap. Same-file writes gained exclusive access. An uncertain write cancelled queued writes for that file.
- **Evidence** The concurrency tests cover overlapping reads, file conflicts and cancellation. `verify.mjs --parallel-read` added a check against two known nodes.
- **Limits** Scheduling applies within one running bridge process. Manual edits and requests through another process remain outside its control.

## 0.2.0 · Expose design operations through a local bridge

<details>
<summary>Full architecture · 0.2.0</summary>

![Full architecture · 0.2.0](docs/history/0.2.0.en.svg)

</details>

### Base request path

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    Note over P,F: Requirement
    P-->>P: Design tools require a signed-in CLI
    Note over P,F: Baseline
    P->>B: Submit a task and file alias
    B->>A: Run the sandboxed CLI
    A->>F: Call authenticated Figma tools
    P->>B: Poll the job with stat
```

- **Problem** Paperclip agents needed access to design operations through an existing authenticated CLI session.
- **Change** `server.mjs` accepted local MCP requests and started the sandboxed CLI. `actions.mjs` defined eight read and status tools and nine optional writes. `files.mjs` and `assets.mjs` resolved registered names. A follow-up build narrowed `peek` to one inline metadata response and added a node-specific read check.
- **Evidence** The tool definitions and server tests show the 17-tool draft configuration and the single active job guard.
- **Limits** A second remote request was rejected while a job was active. The separate PNG export utility could not supply an agent with an inline image during review.
