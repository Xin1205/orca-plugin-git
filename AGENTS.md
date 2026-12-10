# AGENTS.md

This is the working blueprint for the repository. It is intentionally short: use it to make good
decisions, not as a second copy of the README.

- User-facing behavior, features and limitations: `README.md`
- Exact request types: `src/protocol.ts`
- Exact UI: `src/panel.tsx`
- Exact data/status rules: `src/github.ts`, `src/orca-work.ts`, `src/worker.ts`
- Regression expectations: `src/*.test.ts(x)`

## Non-negotiables

1. **Orca native components only in the sidebar panel.** No HTML panel, React DOM, global CSS or
   stylesheets there. The one exception is the full-page board (`src/board/`), an HTML custom
   editor that talks to the same worker through `plugin.request` and never calls GitHub itself.
2. **No stored GitHub tokens.** Use the existing `gh` login.
3. **No custom colors.** Use Orca’s tones only: `neutral`, `accent`, `success`, `warning`,
   `danger`.
4. **Use semantic tones.** Accent = active/working; success = done/merged; warning = needs input;
   danger = destructive/error; neutral = idle/closed/current/unknown.
5. **Keep it compact.** The sidebar is roughly 340–380 px; design for wrapping and scrolling.
6. **Use the panel ↔ worker protocol.** New requests go in `src/protocol.ts`; panels never run
   shell commands directly.
7. **Start Agent is worktree-based.** No create-only flow and no “No agent” option.
8. **Confirm destructive actions inline.** No browser dialogs.
9. **Do not mutate real GitHub data during development or tests.** Use fixtures/mocks; ask first.
10. **Commit/push only when asked** (for example `/cp`). `.orca/` stays ignored.

## Architecture

- `src/panel.tsx`: native components panel, atoms, caches, interactions.
- `src/worker.ts`: trusted worker handlers, validation, persistence, status-bar poll.
- `src/github.ts`: `gh` discovery, REST mapping, errors, search throttle.
- `src/orca-work.ts`: agents, worktrees, linked workspace/PR/agent status.
- `src/git-branches.ts`: local branch picker.
- `src/prompt.ts`: shared issue prompt builder.
- `src/orca-browser.ts`: Orca browser opening.
- `src/protocol.ts`: panel ↔ worker contract.
- `src/board/`: full-page board, a custom editor (HTML + TS) opened on the empty placeholder
  `.orca-issues/Issue 看板` (`src/board-file.ts`, git-ignored) via `board.open` → `editor.open`.
  Loads only while its tab is open; no polling.

The worker runs `gh`, `git` and the `orca` CLI as the user. The panel calls it through
`plugin.request`. Repo identity comes from Orca project metadata or `git`, never the GitHub API.
Orca transpiles TS/TSX at load; there is no build step.

### Worker rules

- Validate input and return `IssuesProblem` messages; do not throw at the panel.
- Use `runAction` for mutations so the detail cache is invalidated.
- Keep list/detail requests single-flight, with at most one queued follow-up.
- Keep stale content visible on failure and show a warning.
- Cache lists/details/meta for 3 minutes. Search is globally throttled to one request every
  2 seconds. Focus revalidation is throttled to 5 seconds. Linked workspace status refreshes every
  20 seconds while visible.
- The refresh buttons always send `refresh: true`, bypass the TTL caches, fetch live data and
  replace the current snapshot. Filter returned issues against the selected Open/Closed state so
  GitHub's list-index lag cannot show closed issues in Open.

## Behavior guardrails

- Follow the focused workspace. Same-repo worktree changes preserve list/detail/search/filters;
  different repos reset.
- Search only on Enter. Typing never fetches. Same query is a no-op unless the previous try failed.
- Issue list defaults to Open, newest first, 20 per page, max 300 visible.
- Detail is inline. Comments load 20 at a time. **Only comments** is persisted and defaults on.
- Comment edit/delete is limited to the active `gh` user. Edit/delete use inline UI; delete confirms.
- Triage covers comment, title/body edit, close/reopen, assign me, labels and milestone.
- Start Agent creates a worktree, starts the selected agent and opens it. The prompt has editable
  task text plus fixed issue context; Preview shows the exact full prompt.
- Links respect `openLinksIn`; use the shared `openIssue` helper.
- Settings: `openLinksIn`, `orcaPlacement`, `defaultAgent`, `defaultBaseBranch`, `promptClosing`.

### Workspace status precedence

- Agent state wins over workspace state.
- Any agent `blocked`/`waiting` → **Agent needs you**.
- Else any `working` → **Agent working**.
- Else all `done` → **Agent done**.
- Multiple agents summarize as `N agents · …`.
- No agent → workspace fallback: Working, Needs input, Done, Active, Idle or Linked.
- **Merged** wins over a finished agent only when: linked PR is merged, no agent is active, no
  uncommitted changes, and worktree HEAD matches the PR head. The merged icon opens the PR.
- New work after merge restores the agent/workspace status.
- In the list row, **Merged** appears only when every linked worktree is merged; otherwise use
  `N workspaces` and the primary worktree.
- Workspace filters: Working and Needs input ignore merged worktrees; Merged requires all linked
  worktrees to be merged.

## UI system

Use only components exported by `orca`. Use atoms with `read/set/update`; no local React state or
DOM APIs.

### Sizes

- **Every `Text`, `Button` and `IconButton` uses `size="xs"`.**
- Do not use `sm` or `md` for these components.
- Use weight, tone, muted text, spacing and separators for hierarchy.
- Inputs, selects, textareas, badges and headings do not expose a size; leave their defaults.

### Component rules

- `Button` and `Link` accept text children only. Do not nest components inside them.
- `Link` has no tone, disabled state or custom color. Use a small danger `Button` for red actions.
- `Badge` is not clickable; use `Button`/`IconButton` for actions.
- `ListItem` with `onPress` cannot contain other controls; put trailing `IconButton`s outside.
- `IconButton` requires `label`; add `tooltip` when needed.
- Use `Markdown` for bodies, `CodeView` for prompt preview, `RelativeTime` for timestamps.
- Use `Callout` for errors and inline confirmations; `EmptyState` for empty/error states.
- Use `Row wrap` for metadata that can overflow at 340 px.

### Layout and interaction

- Prefer `Stack gap="sm"` for cards and `Row gap="xs"` for metadata.
- Avoid deeply nested cards and repeated borders.
- Keep spinners in a fixed slot matching the adjacent `xs` control (24×24) so headers do not jump.
- Destructive actions use an inline confirmation callout with Cancel and a danger action.
- Inline editors use **Write / Preview** and a small Cancel/Save row.
- Keep old content visible while refreshing; never flash an empty state.
- Show action errors inline and preserve the user’s draft.
- Do not fetch while the panel is hidden.
- Do not put controls inside a row that already has a whole-row press target.

## Verification

Run before reporting completion:

```sh
npx -y -p typescript@5.7.3 tsc -p .
orca plugin test .
orca plugin check . --json
orca plugin validate . --json
orca plugin dev reload . --json
```

For UI changes, capture a panel shot:

```sh
orca plugin shot local.github-issues --panel issues --width 420 \
  --out .orca/shots/<name>.png --json
```

For live handler checks:

```sh
orca plugin dev request . workspaces.linked --data '{"workspaceId":"..."}' --json
```

All tests must pass. Add/adjust tests for behavior changes. `panel.test.tsx` covers UI,
`github.test.ts` and `orca-work.test.ts` cover mapping/helpers, and `worker.test.ts` covers
validation. `plugin check` must have zero panel warnings. There is no changelog.

## Security

Capabilities: `trusted-worker`, `workspace:read`, `workspace:write` (only for `editor.open` of the
board placeholder), `storage:own`, `settings:own`. Do not request terminal or agent-launch host
APIs. Never read, write or log GitHub tokens.

## Definition of done

- Behavior matches `README.md` and the tests.
- Native components, tone-only colors and `xs` sizing followed.
- Protocol, worker validation and tests updated.
- `tsc`, plugin tests, `plugin check`, `plugin validate` and reload pass.
- UI changes visually checked when practical.
- README updated for user-visible changes.
- No real GitHub mutations without permission.
