# GitHub Issues for Orca

An Orca plugin that brings GitHub issues into Orca's right sidebar, links them to issue worktrees,
and starts coding agents directly from an issue.

![GitHub Issues for Orca cover](assets/cover.jpg)

This is a **trusted-worker** plugin. It uses your existing GitHub CLI login, keeps no token of its
own, and never rewrites Orca's UI with HTML or custom CSS.

## Requirements

- [Orca](https://github.com/stablyai/orca) 1.4.248 or newer.
- The GitHub CLI (`gh`) installed and signed in (`gh auth status`).
- A workspace backed by a GitHub repository.

## Install

### From Orca's plugin directory

Once the plugin is listed, open **Settings → Plugins**, search for **GitHub Issues**, and install
it. Orca shows the access it needs before enabling it.

### From Git today

Install the repository directly:

```sh
orca plugin install niraj-khatiwada/orca-plugin-git
```

Orca will show what the plugin can access and ask you to approve it. After approval, open the
**Issues** panel from Orca's right sidebar or run **GitHub Issues: Toggle panel** from the command
palette.

### Development

```sh
orca plugin dev load .
orca plugin dev watch .
```

`dev watch` loads the folder into Orca and reloads it on save. The first load needs approval.

## What it does

- Follows the focused workspace and detects its GitHub repository from Orca project metadata or
  the `git` remote.
- Browses open, closed or all issues, with search, sorting and filters for assignee, author, label,
  milestone and workspace state.
- Searches GitHub only when you press Enter, with a global throttle and a three-minute cache.
- The refresh buttons always bypass the cache and fetch live data, replacing the current list or
  detail. Open/Closed rows are filtered against the selected tab, so GitHub's list-index lag cannot
  leave a closed issue under Open.
- Opens issues inside the panel: description, labels, milestone, comments and activity.
- Shows linked pull requests, including cross-repository PRs, with Open/Merged/Closed state.
- Opens GitHub links in your system browser or Orca's built-in browser.
- Comments with Markdown **Write / Preview**, edits/deletes your own comments, and reply quoting.
- Triage actions: edit title/body, close/reopen, assign yourself, labels and milestone.
- **Start Agent** from an issue: creates an Orca worktree linked to that issue, starts the selected
  agent, and opens the workspace. The prompt has editable task text plus fixed issue context; the
  preview shows the exact full prompt.
- Shows each linked worktree's agent state and changed-file count in the issue list and detail.
- Shows **Merged** when a linked PR is merged and no newer commits or uncommitted changes exist.
  Clicking the merged icon opens the PR.
- A **Needs input** banner and a status-bar item tell you when a linked agent needs attention.

Pull requests are excluded from the issue list, matching GitHub's Issues tab.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| **Open links in** | System browser | System browser or Orca browser |
| **Orca browser placement** | Right split pane | Split pane or new tab |
| **Default agent** | Orca default | Agent preselected in Start Agent |
| **Default base branch** | Current branch | Current branch or repository default |
| **Prompt closing instructions** | Built-in text | Final instructions added to the agent prompt |

## Permissions and trust

The plugin asks for:

- `trusted-worker` — its worker runs `gh`, `git` and the `orca` CLI as your user.
- `workspace:read` — see the focused workspace and resolve its repository.
- `storage:own` — cache issue lists and details.
- `settings:own` — read the settings above.

It does not ask for Orca's terminal, agent-launch or workspace-write host APIs. GitHub writes use
the `gh` login and its existing `repo` scope. Start Agent uses the Orca CLI to create the worktree
and launch the agent.

There are no tokens in plugin storage. Never share your `gh` credentials with a plugin.

## How it works

- `src/worker.ts` resolves the focused workspace, repository and request handlers.
- `src/github.ts` calls `gh`, maps GitHub data and turns failures into actionable messages.
- `src/orca-work.ts` reads agents/worktrees and runs Orca worktree and agent commands.
- `src/panel.tsx` renders the panel with Orca's native components.
- `src/protocol.ts` defines the panel ↔ worker contract.

Orca transpiles the TypeScript and TSX at load, so there is no build step.

## Development

```sh
npx -y -p typescript@5.7.3 tsc -p .
orca plugin test .
orca plugin check . --json
orca plugin validate . --json
orca plugin dev reload . --json
```

For a rendered panel screenshot:

```sh
orca plugin shot local.github-issues --panel issues --width 420 \
  --out .orca/shots/issues.png --json
```

See `AGENTS.md` for the project blueprint and UI rules.

## Publishing

This repository is set up as a public community plugin: manifest format 2, MIT license, and a
public repository ready for the `orca-plugin` topic. The community directory lists plugins
automatically; there is no PR or submission form.

1. **Cover and screenshots.** `assets/cover.jpg` (1600×1000) and
   `assets/screenshot-issues.png` (2560×1600) are included. Add more 1280×800+ screenshots to the
   manifest when available.
2. **Add the topic.** This tells the directory to scan the repository:

   ```sh
   gh repo edit --add-topic orca-plugin
   ```

3. **Push a version tag.** The directory pins the newest `vX.Y.Z` tag by commit and file hash:

   ```sh
   git tag v0.1.0
   git push origin v0.1.0
   ```

4. **Check the listing.** Status appears at:

   `https://onorca.dev/plugins/niraj-khatiwada/orca-plugin-git`

   Normally it is listed within an hour if the manifest, license, files and images pass Orca's
   validator and listing policy.

5. **Bump the version for every published change.** A released version is never rebuilt with
   different bytes.

To preview the release entry locally after committing:

```sh
orca plugin release-entry . --json
```

Community listings are machine-checked, not human-reviewed. The official Stably catalog is only
for plugins maintained by Stably; this plugin belongs in the community directory.

## Limitations

- No issue creation.
- No editing or deleting other people's comments.
- Search is limited by GitHub's issue-search API.
- Issue and comment data is not polled; linked agent/PR status refreshes every 20 seconds.
- Remote/SSH base-branch listing falls back to a text field.
- Merged detection needs an Orca-linked PR and a readable PR head.
- Changed-file counts and uncommitted-change detection are local-only.
- Workspace filters apply to issues already loaded in the panel.
- The panel cannot type into an agent's composer; **Show prompt** gives you the copyable prompt.
- Orca's browser may need a separate GitHub sign-in.

## License

MIT. See `LICENSE`.
