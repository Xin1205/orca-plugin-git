# GitHub Issues

A right-sidebar Orca panel that shows the GitHub issues for the workspace you are in.

It follows the focused workspace, detects that workspace's GitHub repository from its `git remote`
(or a GitHub project id when Orca provides one), and asks the GitHub CLI for the issue list. The
panel never holds a GitHub token: it uses the account already signed in to `gh` on this machine.

## Requirements

- Orca 1.4.248 or newer.
- The GitHub CLI (`gh`) installed and signed in (`gh auth status`).
- A workspace backed by a GitHub repository.

## What it shows

- Open, closed, or all issues, newest-created first like GitHub's default sort.
- A GitHub-style list: status icon, title, and “#123 opened … by …” metadata with comment count.
- The repository name has a small **Open issues on GitHub** button that opens the repo’s GitHub
  issues page using the same system/Orca browser setting as issue links.
- Every list row and the issue detail have an external-link icon. A plugin setting chooses whether
  it opens in the system browser or Orca’s built-in browser; Orca can use a right split pane or a
  new tab.
- Server-side search plus filters for assigned-to-me, created-by-me, label, assignee and milestone.
- Sort by newest, oldest, recently updated or most commented.
- Typing never fetches; press Enter to run a search. Repeated Enter on the same text is a no-op
  unless the previous search failed.
- Search, filters and sort apply to the selected Open/Closed tab; choose **All** to search every
  issue. The placeholder names the current scope, such as “Search open issues”.
- Search requests are serialized globally in the worker (at least 2 seconds apart) and cached per
  query for three minutes, so multiple workspaces cannot bypass GitHub’s search rate limit.
- Clicking an issue opens its **details inside the panel**: bordered description and comment
  cards, author avatars, labels and the first comments, with a **GitHub** button for the full
  thread.
- A **Pull requests** card lists pull requests that cross-reference the issue, including
  cross-repository PRs, with **Open / Merged / Closed** state and a GitHub link that follows the
  same browser setting.
- A compact activity timeline merges comments with status events such as labels, assignees,
  milestones, close/reopen, references and renames. **Referenced this** lines link to the source
  commit, pull request or issue when GitHub provides a URL.
- Comments load 20 at a time with a **Load more comments** button in the activity feed.
- An **Only comments** checkbox hides status events; it is on by default and stored at plugin scope,
  so the preference follows you across issues and workspaces.
- Triage actions in the detail view: **comment, edit/delete your own comments, edit title/body,
  close/reopen, assign me, add/remove labels and set a milestone**. Closing and reopening ask for
  confirmation first; the other actions are reversible and apply immediately.
- Editing the issue title/body opens an inline form; the body has **Write / Preview** tabs and saves
  through `gh issue edit`.
- **Start Agent** in the detail header pre-fills a workspace name, lists the repository's git
  branches with the current one first, and lists the agents installed in Orca. Plugin settings choose
  the **default agent** (or Orca's default when blank) and whether the base branch preselects the
  **current branch** or **repository default**. **Start agent** creates a worktree linked to the
  issue, starts the selected agent, and opens the new workspace. **Show prompt** reveals an editable
  prompt containing only the task text; the issue title, repository, URL, labels, milestone and
  closing instructions are added automatically and are not editable. A **Write / Preview** switch
  shows the exact full prompt that will be sent, including that fixed context. The prompt text stays
  the same when the workspace name or base branch changes.
- **Prompt closing instructions** is editable in plugin settings, so the final line sent to the
  agent can be changed without editing the plugin.
- Issues with a linked Orca worktree show a **branch icon** in the list, replaced by an **agent icon**
  when Orca reports an agent in that worktree. Its color and the status badge show the live agent
  state (**Agent working**, **Agent needs you** or **Agent done**), falling back to the workspace
  state (working, needs input, done or idle) when no agent is reported; the tooltip names the
  workspace and agent.
- A linked worktree whose PR is merged and which has no newer commits or uncommitted changes shows
  a green **Merged** badge and check icon instead of the agent state. The check icon opens the PR.
  Starting an agent, adding commits or leaving uncommitted changes switches the row back to the
  agent state. With several linked worktrees, the list row says **Merged** only when all of them
  are merged.
- A **Needs input** warning banner appears when a linked agent is waiting for you, with an **Open**
  action; multiple waiting agents show a count and “N more”.
- The **Filters** panel has a **Workspace** filter: **Any workspace**, **Has workspace**,
  **Working**, **Needs input**, or **Merged**.
- A status-bar item shows how many linked issue agents across Orca need input; pressing it toggles
  the right sidebar.
- The issue detail has an **Orca workspace** card with each linked workspace's branch, agent state,
  last activity and changed-file count. A merged worktree shows **Merged** with a check icon that
  opens its PR. The active worktree shows **Current** instead of Open. Use Orca's own Source Control
  view for reviewing changes. State refreshes every 20 seconds while the panel is visible.
- The comment composer (and inline reply composer) has GitHub-style **Write / Preview** tabs, so
  Markdown can be checked before posting.
- Each comment has **Edit** and **Delete** actions on your own comments. Editing opens an inline
  **Write / Preview** editor and saves through `gh api`; deleting asks for confirmation and then
  removes the comment from the activity feed.
- Each comment has a **Reply** action. It opens a quote-reply composer inline under that comment,
  prefilled with a Markdown blockquote of the original comment (GitHub issues are flat, so this is
  a quote, not a threaded reply).
- 20 issues per page, with a "Load more" button that adds another 20.
- A refresh button and a three-minute cache that survives tab switches and panel restarts.
- Switching between worktrees of the same GitHub repository keeps the issue list, open issue detail,
  search and filters; only linked workspace and agent status refreshes. Switching to a different
  repository resets the panel. Repo identity comes from Orca project metadata or `git`, not the
  GitHub API.
- List and detail requests are single-flight: repeated button presses cannot start parallel
  requests, and at most one follow-up is queued.
- When the panel becomes visible again — after switching sidebar tabs or closing/reopening the
  sidebar — the list or open issue revalidates in the background while the old content stays on
  screen. Revalidation is throttled to once every 5 seconds, and nothing is fetched while the panel
  is hidden.
- If GitHub cannot be reached, the last good list or detail stays visible with a warning.

Pull requests are excluded, matching GitHub's Issues tab.

## Permissions

The plugin asks for:

- `trusted-worker`: its worker calls `gh` as your user.
- `workspace:read`: to see the focused workspace and resolve its repository.
- `storage:own`: to cache the last issue list.
- `settings:own`: to read the **Open links in**, **Orca browser placement**, **Default agent**,
  **Default base branch** and **Prompt closing instructions** settings.

It does **not** ask for Orca's terminal, agent or write host APIs. Triage writes use the same `gh`
login and its existing `repo` scope. **Start Agent** runs the Orca CLI from the trusted worker to
create a worktree and, when chosen, launch an agent.

## Develop

```sh
orca plugin validate .
orca plugin dev watch . --check --shot .orca/shots
orca plugin test .
npx -p typescript tsc -p .
```

`orca plugin dev watch` loads the folder into Orca. The first load needs approval; it prints the
exact access list and the command to approve it. Ctrl-C unloads the development folder.

To show the panel without opening the window:

```sh
orca plugin open local.github-issues --panel issues
```

## How it works

- `src/worker.ts` finds the focused workspace and its repository.
- `src/github.ts` locates `gh`, calls the GitHub REST API, normalizes issues, and maps failures to
  actionable messages.
- `src/orca-work.ts` lists installed agents, linked workspaces and runs `orca worktree create` for
  **Start Agent**; it also opens a linked workspace.
- `src/git-branches.ts` lists local branches with `git` for the base-branch picker.
- `src/panel.tsx` renders the list with Orca's native components.
- `src/protocol.ts` types the panel ↔ worker request.

Orca transpiles the TypeScript and TSX when it loads the plugin, so there is no build step. A
worker save restarts the worker; the panel's cache lives in plugin storage.

## Limitations

- The panel can comment, edit/delete your own comments, edit the title/body, close/reopen, assign
  you, edit labels and set a milestone. It cannot create issues, edit other people's comments or
  delete other people's comments yet.
- The detail view shows comments 20 at a time and up to 100 status events; very long bodies are
  truncated. Comments over 8,000 characters can be deleted but not edited in the panel; use
  **GitHub** for the complete thread.
- Search uses GitHub’s issue-search API, which is limited to about 30 requests/minute and 1,000
  results per query. The worker’s global throttle and three-minute cache keep normal use well below
  that; very broad searches may be capped by GitHub.
- Issue and comment data is not polled while the panel stays open; a comment updated on GitHub
  appears after a manual refresh or the next time the panel becomes visible again. Linked
  workspace, agent and merged-PR status refreshes every 20 seconds.
- Auto-detection for SSH workspaces relies on Orca's project metadata. A remote workspace that Orca
  does not already know as a GitHub project shows a clear "could not detect" message.
- GitHub Enterprise works when `gh` is authenticated to that host.
- The right sidebar is narrow, so the panel is designed for roughly 340–380px.
- **Start Agent** needs at least one commit in the repository, an Orca-managed Git project and an
  installed agent. A taken workspace name gets a numeric suffix from Orca. The selected agent must
  exist on the workspace's host; if the agent fails to start, the worktree still opens and the
  prompt appears in a card so you can copy it or retry.
- The base-branch picker reads the local repository's git branches. For an SSH/runtime workspace,
  or when git cannot read the folder, it falls back to a text field. **Repo default** leaves the
  base branch to Orca.
- Orca does not expose an API for pre-filling an agent's chat composer, so the plugin cannot put
  the prompt into the agent input for you; **Show prompt** is the editable copy.
- Workspace indicators only include worktrees where Orca has a linked GitHub issue. A worktree made
  outside **Start Agent** can be linked with `orca worktree set --worktree <path> --issue <number>`.
- **Merged** relies on Orca's linked PR and the PR's head commit. A worktree merged without a linked
  PR, or a PR whose head cannot be read from GitHub, keeps the agent/workspace status instead.
  Uncommitted changes are detected for local worktrees; remote worktrees rely on committed HEAD.
- Changed-file counts use local `git status`. For an SSH/runtime workspace the count is omitted.
  Review changes in Orca's Source Control view.
- The Workspace filter is client-side over the issues already loaded in the panel. An issue whose
  linked workspace is waiting but which is not on the current page will not appear in that filtered
  list; the Needs input banner can still open the workspace directly.
- Opening in Orca’s browser uses the Orca CLI (`orca tab create`), not a plugin host API. It uses
  Orca’s browser profile, so GitHub may need a separate sign-in there. If the Orca window is
  unavailable, the panel shows the CLI error with a retry hint.
