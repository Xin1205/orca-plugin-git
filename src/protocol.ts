// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export {}

export type IssueFilter = 'open' | 'closed' | 'all'
export type IssueSort = 'newest' | 'oldest' | 'updated' | 'comments'

export type IssueLabel = {
  name: string
  tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
}

export type GitHubIssue = {
  number: number
  title: string
  state: 'open' | 'closed'
  url: string
  author: string | null
  labels: IssueLabel[]
  assignees: string[]
  comments: number
  createdAt: number
  updatedAt: number
  /** Task-list progress from the body's `- [ ]` / `- [x]` lines; absent when there are none. */
  checklist?: { done: number; total: number }
}

export type RepoRef = {
  host: string
  owner: string
  name: string
}

export type IssuesSnapshot = {
  repo: RepoRef & { fullName: string }
  /** Orca's repo id, when known; the same for every worktree of this repo. */
  repoId?: string | null
  filter: IssueFilter
  issues: GitHubIssue[]
  fetchedAt: number
  hasMore: boolean
  totalCount?: number
  /** True when GitHub could not be reached and this is the last good answer. */
  stale?: boolean
}

export type IssuesProblem = {
  code: string
  message: string
  next?: string
}

export type IssuesResponse = {
  snapshot?: IssuesSnapshot
  problem?: IssuesProblem
}

export type IssueComment = {
  id: string
  author: string | null
  body: string
  createdAt: number
  url: string
  /** True when the comment body was shortened for display and must not be saved back. */
  truncated?: boolean
}

export type IssueMilestone = {
  number: number
  title: string
}

export type IssueDetail = GitHubIssue & {
  body: string
  stateReason: string | null
  milestone: IssueMilestone | null
}

export type LinkedPullRequestState = 'open' | 'closed' | 'merged'

export type LinkedPullRequest = {
  number: number
  title: string
  url: string
  state: LinkedPullRequestState
  /** Head commit recorded when the PR merged; used to spot work added after the merge. */
  headRefOid?: string | null
  mergedAt?: number | null
}

export type IssueEvent = {
  id: string
  event: string
  actor: string | null
  createdAt: number
  label?: { name: string; tone: IssueLabel['tone'] } | null
  assignee?: string | null
  milestone?: string | null
  stateReason?: string | null
  pullRequest?: LinkedPullRequest
  /** Commit SHA for a commit reference. */
  commitId?: string
  /** Web URL for this reference, when GitHub provides one. */
  referenceUrl?: string
}

export type IssueDetailSnapshot = {
  issue: IssueDetail
  comments: IssueComment[]
  commentsHasMore: boolean
  events: IssueEvent[]
  pullRequests?: LinkedPullRequest[]
  fetchedAt: number
  /** The active gh account, so the panel can show "Assign to me" state. */
  viewer: string | null
  /** True when GitHub could not be reached and this is the last good answer. */
  stale?: boolean
}

export type IssueDetailResponse = {
  detail?: IssueDetailSnapshot
  problem?: IssuesProblem
}

export type IssueCommentsResponse = {
  comments?: IssueComment[]
  hasMore?: boolean
  problem?: IssuesProblem
}

export type RepoLabel = {
  name: string
  description: string
  tone: IssueLabel['tone']
}

export type RepoMilestone = {
  number: number
  title: string
  state: 'open' | 'closed'
}

export type RepoMeta = {
  labels: RepoLabel[]
  milestones: RepoMilestone[]
  assignees: string[]
}

export type RepoMetaResponse = {
  meta?: RepoMeta
  problem?: IssuesProblem
}

export type IssueActionResult = {
  ok?: true
  problem?: IssuesProblem
}

export type TodoStatusName = 'todo' | 'ready' | 'doing' | 'review' | 'done'
export type TodoPriorityName = 'high' | 'medium' | 'low'

/** The issue's labels and state after a status or priority change. */
export type IssueLabelsResult = {
  ok?: true
  labels?: IssueLabel[]
  state?: 'open' | 'closed'
  problem?: IssuesProblem
}

export type IssueCreateResult = {
  issue?: GitHubIssue
  problem?: IssuesProblem
}

export type InstalledAgent = {
  id: string
  name: string
  default: boolean
}

export type AgentsInstalledResponse = {
  agents?: InstalledAgent[]
  problem?: IssuesProblem
}

export type StartWorkIssue = {
  number: number
  title: string
  body: string
  url: string
  labels: string[]
  milestone: string | null
}

export type WorktreeInfo = {
  id?: string
  path?: string
  branch?: string
  workspaceId?: string
}

export type StartWorkResponse = {
  created?: true
  worktree?: WorktreeInfo
  prompt?: string
  agentProblem?: IssuesProblem
  problem?: IssuesProblem
}

export type BranchListResponse = {
  branches?: string[]
  current?: string | null
  problem?: IssuesProblem
}

export type LinkedWorkspaceState =
  | 'working'
  | 'needs-input'
  | 'done'
  | 'active'
  | 'inactive'
  | 'unknown'

export type LinkedAgentState = 'working' | 'blocked' | 'waiting' | 'done'

export type LinkedAgent = {
  /** Agent kind, such as `opencode2` or `claude`. */
  kind: string | null
  state: LinkedAgentState
  /** Chat or task title Orca associates with the agent. */
  title: string | null
  updatedAt: number | null
}

export type LinkedWorkspace = {
  issueNumber: number
  worktreeId: string
  name: string
  branch: string | null
  path: string
  hostId?: string | null
  state: LinkedWorkspaceState
  lastActivityAt: number | null
  changedFiles?: number | null
  /** Agents running in this worktree, most relevant first. */
  agents?: LinkedAgent[]
  /** The PR Orca links to this worktree, when it knows one. */
  pullRequest?: LinkedPullRequest
  /** True when the linked PR is merged and the worktree has no work after that merge. */
  merged?: boolean
}

export type LinkedWorkspacesResponse = {
  workspaces?: LinkedWorkspace[]
  problem?: IssuesProblem
}

export type WorkspaceRepoResponse = {
  workspaceId?: string
  repoId?: string | null
  path?: string
  repo?: RepoRef | null
  problem?: IssuesProblem
}

export function isIssueFilter(value: unknown): value is IssueFilter {
  return value === 'open' || value === 'closed' || value === 'all'
}

export function isIssueSort(value: unknown): value is IssueSort {
  return value === 'newest' || value === 'oldest' || value === 'updated' || value === 'comments'
}

declare module 'orca' {
  interface PluginRequests {
    /** Issues for the focused workspace's GitHub repository. */
    'issues.list': {
      input: {
        workspaceId?: string
        filter?: IssueFilter
        /** Server-side search text. */
        search?: string
        sort?: IssueSort
        assignedToMe?: boolean
        createdByMe?: boolean
        label?: string
        assignee?: string
        milestone?: string
        /** How many issues to show; the panel offers "Load more". */
        limit?: number
        /** Skip the short cache and ask GitHub now. */
        refresh?: boolean
      }
      output: IssuesResponse
    }
    /** One issue and its first page of comments, for the in-panel detail view. */
    'issues.detail': {
      input: {
        repo: RepoRef
        number: number
        refresh?: boolean
        /** How many comments to load; the panel grows this with "Load more comments". */
        commentsLimit?: number
      }
      output: IssueDetailResponse
    }
    /** One page of comments for "Load more comments". */
    'issues.comments': {
      input: { repo: RepoRef; number: number; page: number }
      output: IssueCommentsResponse
    }
    /** Repo labels and milestones for the triage pickers. */
    'issues.repoMeta': {
      input: {
        repo: RepoRef
        refresh?: boolean
      }
      output: RepoMetaResponse
    }
    'issues.comment': {
      input: { repo: RepoRef; number: number; body: string }
      output: IssueActionResult
    }
    'issues.editComment': {
      input: { repo: RepoRef; number: number; commentId: string; body: string }
      output: IssueActionResult
    }
    'issues.deleteComment': {
      input: { repo: RepoRef; number: number; commentId: string }
      output: IssueActionResult
    }
    'issues.setState': {
      input: {
        repo: RepoRef
        number: number
        state: 'open' | 'closed'
        reason?: 'completed' | 'not planned'
      }
      output: IssueActionResult
    }
    'issues.update': {
      input: { repo: RepoRef; number: number; title: string; body: string }
      output: IssueActionResult
    }
    'issues.assignMe': {
      input: { repo: RepoRef; number: number; assign: boolean }
      output: IssueActionResult
    }
    'issues.setLabel': {
      input: { repo: RepoRef; number: number; name: string; add: boolean }
      output: IssueActionResult
    }
    /** Moves an issue to a todo status label; 完成 closes it, leaving 完成 reopens it. */
    'issues.setStatus': {
      input: { repo: RepoRef; number: number; status: TodoStatusName }
      output: IssueLabelsResult
    }
    /** Sets or clears the 優先 label. */
    'issues.setPriority': {
      input: { repo: RepoRef; number: number; priority: TodoPriorityName | null }
      output: IssueLabelsResult
    }
    /** Creates a todo issue, or a note (an issue labelled 筆記). */
    'issues.create': {
      input: { repo: RepoRef; title: string; kind: 'todo' | 'note' }
      output: IssueCreateResult
    }
    /** Opens the full-page board (a custom editor) in a tab of the workspace. */
    'board.open': {
      input: { workspaceId?: string }
      output: IssueActionResult
    }
    'issues.setMilestone': {
      input: { repo: RepoRef; number: number; milestone: number | null }
      output: IssueActionResult
    }
    'browser.open': {
      input: {
        url: string
        placement: 'split' | 'tab'
        workspaceId?: string
      }
      output: IssueActionResult
    }
    'agents.installed': {
      input: Record<string, never>
      output: AgentsInstalledResponse
    }
    'branches.list': {
      input: { workspaceId?: string }
      output: BranchListResponse
    }
    'workspaces.linked': {
      input: { workspaceId?: string }
      output: LinkedWorkspacesResponse
    }
    'workspace.repo': {
      input: { workspaceId?: string }
      output: WorkspaceRepoResponse
    }
    'work.open': {
      input: { path: string }
      output: IssueActionResult
    }
    'work.start': {
      input: {
        workspaceId?: string
        repo: RepoRef
        issue: StartWorkIssue
        name: string
        baseBranch?: string
        agent?: string
        promptBody?: string
        promptClosing?: string
      }
      output: StartWorkResponse
    }
  }
}
