# Regrade one task offline

Use this tool to see which checks the assigned designer has reported across several comments. It reads JSON from standard input, writes a summary to standard output and makes no network calls. It never advances an assignment, retries a write or grants design approval.

Export **one verified assignment in one run**. Confirm the task, assignee and role against your own records and include the full comment history. A file cannot authenticate its own contents. Keep that export private and outside the repository.

Run this from the project root.

```sh
node qa/regrade.mjs < report-input.json
```

The following example uses fictional identifiers. The first comment records a structural check. The supplement reports an incomplete visual check. The summary retains the first check and returns `needs_review` with exit code 2.

```json
{
  "taskId": "example-item",
  "agentId": "example-designer",
  "role": "Designer",
  "phase": "inspection",
  "status": "done",
  "checks": ["peek", "review"],
  "ids": ["Card"],
  "comments": [
    {
      "issueId": "example-item",
      "authorAgentId": "example-designer",
      "createdAt": "2025-01-01T10:00:00Z",
      "body": "QA_ID Card=1:2\nQA_CHECK peek | PASS | Card has one text layer"
    },
    {
      "issueId": "example-item",
      "authorAgentId": "example-designer",
      "createdAt": "2025-01-01T10:03:00Z",
      "body": "QA_CHECK review | PARTIAL | Header image unavailable\nQA_END Designer inspection STOP"
    }
  ]
}
```

## Recording evidence

- Each comment must belong to the specified task. The reader ignores other authors and orders the assignee’s comments by `createdAt`. Provide distinct ISO 8601 timestamps with time zones.
- Choose `checks` from the 18 bridge tool names or `queue`, `serialization`, `preservation`, `png`, `playback`, `variants` and `fill`. Keep the rubric fixed throughout the assignment.
- Optional `ids` names the node aliases to check for conflicts. Each alias identifies a distinct Figma node. Use a single `QA_ID Card=1:2 Title=1:3` line in the final record. Omit that line if there are no aliases. Aliases, role and phase use up to 32 ASCII letters, digits or underscores and start with a letter.
- Use one `QA_CHECK key | status | evidence` line per check. State a concrete observation in 1–700 characters. Supported statuses are `PASS`, `PARTIAL`, `FAIL`, `UNVERIFIED` and their Korean equivalents `통과`, `부분`, `실패`, `미검증`.
- End the comment with `QA_END role phase SAFE` only after every operation has ended and all uncertain writes have been reconciled. Use `STOP` when blocked or uncertain.

## Interpreting results

Each row has a `reported` status and a one-based `source` position among the assignee's comments. A missing row has `MISSING` and a null source. The `retained` array lists checks sourced from earlier comments. A newer partial result replaces an earlier pass for the same check. Earlier failures and stop signals persist. Conflicting node IDs can downgrade a reported pass.

If any assigned comment reports `uploadPhase=before_post` or `uploadPhase=post_unconfirmed`, affected upload checks can score at most `PARTIAL`. A `visualCheck=unverified` or `IMAGE_VIEW_UNVERIFIED` warning also limits image and visual checks. The output flags these cases with `upload_incomplete` or `visual_unverified` even if a later comment reports success. Keep the original record and reconcile the canvas separately. Do not replay an unconfirmed upload.

| Exit code | Result |
| --- | --- |
| 0 | `reported_complete` requires task status `done`, one complete closing record in the latest assignee comment, all checks reported as passing, and no unresolved warnings. |
| 2 | `needs_review` indicates a blocked task, pending evidence, uncertain ordering, incomplete signoff or a conflicting report. Read the fixed reason codes and check the original evidence privately. |
| 1 | Invalid input, extra arguments or an export over 4 MiB. Limit input to 500 comments of at most 100,000 characters each. |

The reader assesses consistency of reported results. It cannot confirm design changes or inspect pixels. A single complete result never authorizes automated follow-up. The summary omits task, assignee and node IDs, free text, images, credentials and links. Avoid entering secrets in the first place.

Run `node --test qa/*.test.mjs` from the project root to test the offline reader.
