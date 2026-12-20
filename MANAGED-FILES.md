# Install and upgrade managed files · 0.5.0

## Install

Use the same local account as Antigravity. Check `agy mcp list` for the official remote Figma server and sign in interactively. Use Node 22.14+ with built-in SQLite. Run `node setup.mjs --empty` for a new, empty registry, or keep the existing [test-file setup](README.md). An empty installation has no implicit file. Pass a registered alias to every design job. The smoke checks that write to `test` require a dedicated test file.

Run `node files.mjs plans` privately. The fixed file client reads the owner-only Antigravity CLI OAuth cache for the exact official MCP endpoint. It neither refreshes credentials nor accepts a PAT. Keep that file private. If its format changes or access expires, check the interactive CLI sign-in. No Figma REST API is used.

Create an owner-only `local.policy.json` beside the server. Replace the synthetic keys with verified values. Omit the example approval unless the administrator has verified the exact file, editor and location. Omit `projectId` for the selected plan's drafts.

```json
{
  "enabled": false,
  "targets": [{"id":"work","planKey":"team::123","projectId":"456"}],
  "defaultTarget": "work",
  "editors": ["design","figjam","slides"],
  "limit": 16,
  "write": false,
  "approved": [{"fileKey":"Sample123","editorType":"design","name":"Reference"}]
}
```

The bridge reads this policy at admission and execution. Each target identifies one approved plan and optional project. Verify the pairing in Figma before configuring it. The MCP catalog has no general project membership lookup. With multiple targets, set a default or pass a configured target ID. An unknown target fails closed. The bridge requires a matching Full seat. `limit` is 1–64 additional registrations, excluding a reserved test file, and includes pending creation reservations.

Start with `npm run drafts`. Refresh the Paperclip catalog, verify both schemas and the `reg_file` alias and restrict both new tools to the intended agents using a separate profile. Some installations automatically include discovered tools in a company profile. Check effective access for both authorized and unrelated agents after every refresh. Use fresh sessions and update [the skill](skills/figma-bridge/SKILL.md). Only then set `enabled` to true for creation. Set `write` to true for editable new Design files. Defaults are disabled, Design only and read-only for new registrations. Agent arguments cannot select a role, raw plan, project or write flag. Protect the shared bridge bearer token from agents and other local users.

The short name `reg_file` maps directly to `register_file` for clients that discard prefixed names longer than 64 characters. Grant or deny both spellings together. Both run the same validation, approval and read-only checks.

## Designer workflow

1. Check `files` and reuse an alias. This lists bridge registrations only. Older entries without metadata show the alias as name and null as registration time.
2. For an authorized new file call `create_file` once with `{"alias":"ux","name":"Wireframes","editorType":"design","requestId":"work-001"}`. Choose a stable ID per logical request. For an approved existing file use `register_file` with `alias` and an HTTPS Figma URL. The URL must match an approved key and editor, or a previously completed creation under an allowed destination. Registration drops query parameters and always starts read-only.
3. Poll `stat` with the returned job ID at least five seconds apart. Check `files` and `peek` before editing. Design supports all legacy operations subject to policy. Other editors support file-level `peek` only. The access probe uses Design metadata and, for writable creation or other editors, a fixed, non-mutating plugin query. Future write access is enforced by Figma on each edit. A successful probe is no guarantee of edit rights.

## Recovery and administration

- A durable send record precedes each create call. A missing response blocks the request and alias even after restart. Check `node files.mjs requests` privately. Never generate a new request ID to resolve a timeout. If no file can be verified, keep the fence. After independently verifying the actual original file, plan and editor, an administrator can run `node files.mjs confirm REQUEST_ID` and enter the verified URL while the bridge is stopped.
- A confirmed creation with failed registration is `partial`. Restore access or fix storage, then submit identical creation arguments. The bridge uses the recorded key and checks the registry again. A completed request returns its historical receipt even after a rename or removal. Use `files` for current state. After a gateway failure use a fresh session and inspect state first.
- Check with `node files.mjs check ALIAS`. Run `node files.mjs rename OLD NEW`, `read ALIAS`, `write ALIAS` or `remove ALIAS` as the local administrator. Grant write only after verifying edit permission and the intended scope. Removal affects only the bridge. Drain jobs first. CLI changes and registration commits use the same SQLite write lock.
- For registry recovery stop the bridge, preserve the current files, verify the prior snapshot and use `node files.mjs restore`. Restoring an earlier snapshot can undo permission changes. Audit all aliases before restarting. Never discard or rewind the request journal to retry a write.

## Upgrade from 0.4.7

Drain `jobs` and stop the service. Back up the entire private installation including configuration, assets, registry, policy and any request database and sidecars. Replace tracked code and docs only. Keep all `local.*` data private. Run `npm run architecture`, `npm run architecture:check` and `npm test`. Start with the previous flags, run `node verify.mjs` and check the original aliases and assets. Expect 9 read-only or 21 draft-mode entries (20 operations plus one alias) and default concurrency/queue limits of 2/16. Follow the profile steps above.

For rollback, drain and stop, save current state separately, then restore the old code and compatible registry. Older versions accept only Design URLs. Preserve every newer request record for the next upgrade and reconcile subsequent registrations before re-enabling creation. Refresh the catalog and restore the matching skill and access profile.

[Official MCP tool reference](https://developers.figma.com/docs/figma-mcp-server/tools-and-prompts/) · [Official creation skill](https://github.com/figma/mcp-server-guide/blob/main/skills/figma-create-new-file/SKILL.md)
