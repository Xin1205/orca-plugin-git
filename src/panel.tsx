// A right-sidebar panel. Orca strips the types and compiles the JSX when the panel loads.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Checkbox,
  Collapsible,
  CodeView,
  EmptyState,
  Heading,
  host,
  IconButton,
  Input,
  Link,
  List,
  ListItem,
  Markdown,
  on,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  settings,
  shell,
  Spinner,
  Stack,
  Tab,
  Tabs,
  Text,
  Textarea,
  update,
  type PanelContext
} from 'orca'
import {
  isIssueFilter,
  isIssueSort,
  type GitHubIssue,
  type InstalledAgent,
  type IssueActionResult,
  type IssueComment,
  type IssueDetailSnapshot,
  type IssueEvent,
  type IssueFilter,
  type IssuesProblem,
  type IssuesSnapshot,
  type IssueSort,
  type LinkedAgent,
  type LinkedAgentState,
  type LinkedPullRequest,
  type LinkedWorkspace,
  type LinkedWorkspaceState,
  type RepoLabel,
  type RepoMeta,
  type RepoMilestone,
  type RepoRef,
  type WorktreeInfo
} from './protocol'
import { DEFAULT_PROMPT_CLOSING, issuePrompt } from './prompt'
import {
  countChecklist,
  groupByStatus,
  isNote,
  LIST_GROUP_ORDER,
  neighbourStatuses,
  otherLabels,
  PRIORITY_INFO,
  PRIORITY_ORDER,
  priorityOf,
  progressSegments,
  PROGRESS_ORDER,
  STATUS_INFO,
  STATUS_ORDER,
  statusOf,
  summarizeProgress,
  withPriority,
  withStatus,
  type TodoPriority,
  type TodoStatus
} from './kanso'

const FILTER_LABEL: Record<string, string> = { open: '開啟中', closed: '已關閉', all: '全部' }
const DEFAULT_LIMIT = 20
const COMMENT_PAGE_SIZE = 20
const MAX_VISIBLE = 300
const PANEL_CACHE_TTL = 3 * 60_000

const snapshot = atom<IssuesSnapshot | null>(null)
const problem = atom<IssuesProblem | null>(null)
const loading = atom(false)
const activeWorkspace = atom<string | null>(null)
// Todo view: 全部 by default so 完成 (closed) issues count in the progress bar.
const filter = atom<IssueFilter>('filter', 'all', {
  persist: 'plugin',
  version: 2,
  migrate: () => 'all'
})
const limit = atom(DEFAULT_LIMIT)
const searchDraft = atom('')
const searchQuery = atom('')
const sort = atom<IssueSort>('sort', 'newest', { persist: 'plugin' })
const assignedToMe = atom(false)
const createdByMe = atom(false)
const labelFilter = atom('')
const assigneeFilter = atom('')
const milestoneFilter = atom('')
const workspaceFilter = atom('')
const filtersOpen = atom(false)
const openLinksIn = atom<'system' | 'orca'>('system')
const orcaPlacement = atom<'split' | 'tab'>('split')
const defaultAgent = atom('')
const defaultBaseBranch = atom<'current' | 'repo'>('current')
const promptClosing = atom(DEFAULT_PROMPT_CLOSING)
const browserProblem = atom<IssuesProblem | null>(null)
const activeBranch = atom<string | null>(null)
const activeRepoId = atom<string | null>(null)
const activeWorkspacePath = atom<string | null>(null)

type CreatedPrompt = {
  issueNumber: number
  name: string
  path: string
  workspaceId: string
  prompt: string
  agentProblem: IssuesProblem | null
}

const startOpen = atom(false)
const startName = atom('')
const startBase = atom('')
const startAgent = atom('')
const startBusy = atom(false)
const startProblem = atom<IssuesProblem | null>(null)
const startResult = atom<WorktreeInfo | null>(null)
const startPromptOpen = atom(false)
const startPromptText = atom('')
const startPromptPreview = atom(false)
const createdPrompt = atom<CreatedPrompt | null>(null)
const installedAgents = atom<InstalledAgent[] | null>(null)
const agentsLoading = atom(false)
const agentsProblem = atom<IssuesProblem | null>(null)
const baseBranches = atom<string[] | null>(null)
const baseCurrentBranch = atom<string | null>(null)
const branchesLoading = atom(false)
const branchesProblem = atom<IssuesProblem | null>(null)
const linkedWorkspaces = atom<LinkedWorkspace[] | null>(null)
const workspaceProblem = atom<IssuesProblem | null>(null)
const onlyComments = atom('only-comments', true, {
  persist: 'plugin',
  version: 2,
  migrate: () => true
})

const selected = atom<GitHubIssue | null>(null)
const detail = atom<IssueDetailSnapshot | null>(null)
const detailProblem = atom<IssuesProblem | null>(null)
const detailLoading = atom(false)

const actionBusy = atom(false)
const actionProblem = atom<IssuesProblem | null>(null)
const commentsLoading = atom(false)
const commentsProblem = atom<IssuesProblem | null>(null)
const commentBody = atom('')
const commentPreview = atom(false)
const replyingTo = atom<IssueComment | null>(null)
const editingComment = atom<IssueComment | null>(null)
const editingCommentBody = atom('')
const editingCommentPreview = atom(false)
const deletingComment = atom<IssueComment | null>(null)
const pendingState = atom<'close' | null>(null)
const triageOpen = atom(false)
const labelsOpen = atom(false)
const milestoneOpen = atom(false)
const editOpen = atom(false)
const editTitle = atom('')
const editBody = atom('')
const editPreview = atom(false)
const repoMeta = atom<RepoMeta | null>(null)
const metaLoading = atom(false)
const metaProblem = atom<IssuesProblem | null>(null)

// Todo layer: status/priority labels, list/board view, quick add and notes.
const viewMode = atom<'list' | 'board'>('view-mode', 'list', { persist: 'plugin' })
const newTodoDraft = atom('')
const newNoteDraft = atom('')
const createBusy = atom<'todo' | 'note' | null>(null)
const createProblem = atom<IssuesProblem | null>(null)
const moveBusy = atom<number | null>(null)
const moveProblem = atom<IssuesProblem | null>(null)
/**
 * Changes made from this panel, shown on top of list snapshots fetched before GitHub's search
 * index caught up (search lags writes by a few seconds).
 */
type IssuePatch = { repo: string; issue: GitHubIssue; at: number; created: boolean }
const issuePatches = atom<IssuePatch[]>([])
const SEARCH_LAG_MS = 60_000

// The panel process stays alive while the panel is open; these make tab and back navigation
// instant. The worker's storage cache carries the same data across panel restarts.
const listCache = new Map<string, IssuesSnapshot>()
const detailCache = new Map<string, IssueDetailSnapshot>()
const metaCache = new Map<string, { meta: RepoMeta; fetchedAt: number }>()
let metaRepoKey: string | null = null
let metaInFlight = false
let actionInFlight = false
let agentsLoadedAt = 0
let branchesRequestId = 0
let startWorkInFlight = false
let linkedInFlight = false
let linkedLoadedAt = 0
let linkedTimer: ReturnType<typeof setInterval> | null = null

let requestSeq = 0
let workspaceChangeSeq = 0
let controller: AbortController | null = null
let listInFlight = false
let queuedList = false
let queuedListRefresh = false

let detailSeq = 0
let detailController: AbortController | null = null
let detailInFlight = false
let queuedDetail: { issue: GitHubIssue; repo: RepoRef; refresh: boolean } | null = null

// Panel focus: revalidate when the sidebar tab becomes visible again.
let panelVisible: PanelContext['visible'] | null = null
let wasVisible = true
let focusTimer: ReturnType<typeof setTimeout> | null = null
let lastFocusRefresh = 0
let pendingRefresh = false
const FOCUS_REFRESH_THROTTLE = 5_000

function listKey(workspaceId: string | null, state: IssueFilter): string {
  return [
    workspaceId ?? 'focused',
    state,
    read(sort),
    read(searchQuery),
    read(assignedToMe) ? 1 : 0,
    read(createdByMe) ? 1 : 0,
    read(labelFilter),
    read(assigneeFilter),
    read(milestoneFilter)
  ].join('|')
}

function detailKey(repo: RepoRef, number: number): string {
  return `${repo.host}/${repo.owner}/${repo.name}#${number}`
}

function repoIdentity(repo: RepoRef | null | undefined): string | null {
  return repo ? `${repo.host}/${repo.owner}/${repo.name}` : null
}

function recordPatch(repo: RepoRef, issue: GitHubIssue, created: boolean): void {
  const key = repoIdentity(repo)
  if (!key) return
  const now = Date.now()
  update(issuePatches, (patches) => [
    ...patches.filter(
      (patch) =>
        now - patch.at < 5 * SEARCH_LAG_MS &&
        !(patch.repo === key && patch.issue.number === issue.number)
    ),
    {
      repo: key,
      issue,
      at: now,
      created: created || patches.some(
        (patch) => patch.repo === key && patch.issue.number === issue.number && patch.created
      )
    }
  ])
}

function hasListQuery(): boolean {
  return Boolean(
    read(searchQuery).trim() ||
      read(assignedToMe) ||
      read(createdByMe) ||
      read(labelFilter) ||
      read(assigneeFilter) ||
      read(milestoneFilter)
  )
}

/** The snapshot's issues with this panel's recent changes laid over them. */
function patchedIssues(current: IssuesSnapshot): GitHubIssue[] {
  const key = repoIdentity(current.repo)
  const live = read(issuePatches).filter(
    (patch) => patch.repo === key && current.fetchedAt < patch.at + SEARCH_LAG_MS
  )
  if (live.length === 0) return current.issues
  const byNumber = new Map(live.map((patch) => [patch.issue.number, patch]))
  const matches = (issue: GitHubIssue) =>
    current.filter === 'all' || issue.state === current.filter
  const present = new Set(current.issues.map((issue) => issue.number))
  const issues = current.issues.flatMap((issue) => {
    const patch = byNumber.get(issue.number)
    if (!patch) return [issue]
    const next = { ...issue, labels: patch.issue.labels, state: patch.issue.state }
    return matches(next) ? [next] : []
  })
  const created = hasListQuery()
    ? []
    : live
        .filter((patch) => patch.created && !present.has(patch.issue.number))
        .map((patch) => patch.issue)
        .filter(matches)
        .reverse()
  return [...created, ...issues]
}

/** Shows a status/priority change everywhere the issue is on screen. */
function applyIssueChange(repo: RepoRef, next: GitHubIssue): void {
  recordPatch(repo, next, false)
  detailCache.delete(detailKey(repo, next.number))
  const shown = read(selected)
  if (shown?.number === next.number) {
    set(selected, { ...shown, labels: next.labels, state: next.state })
    updateDetailSnapshot((value) => ({
      ...value,
      issue: {
        ...value.issue,
        labels: next.labels,
        state: next.state,
        stateReason:
          next.state === value.issue.state
            ? value.issue.stateReason
            : next.state === 'closed'
              ? 'completed'
              : null
      }
    }))
  }
}

async function changeIssueStatus(issue: GitHubIssue, status: TodoStatus): Promise<void> {
  const current = read(snapshot)
  if (!current || read(moveBusy) !== null || statusOf(issue) === status) return
  const repo = current.repo
  set(moveBusy, issue.number)
  set(moveProblem, null)
  try {
    const result = await plugin.request(
      'issues.setStatus',
      { repo, number: issue.number, status },
      { timeoutMs: 60_000 }
    )
    if (result.problem) {
      set(moveProblem, result.problem)
      return
    }
    const expected = withStatus(issue, status)
    applyIssueChange(repo, {
      ...issue,
      labels: result.labels ?? expected.labels,
      state: result.state ?? expected.state
    })
  } catch (error) {
    set(moveProblem, requestProblem(error))
  } finally {
    set(moveBusy, null)
  }
}

async function changeIssuePriority(
  issue: GitHubIssue,
  priority: TodoPriority | null
): Promise<void> {
  const current = read(snapshot)
  if (!current || read(moveBusy) !== null || priorityOf(issue) === priority) return
  const repo = current.repo
  set(moveBusy, issue.number)
  set(moveProblem, null)
  try {
    const result = await plugin.request(
      'issues.setPriority',
      { repo, number: issue.number, priority },
      { timeoutMs: 60_000 }
    )
    if (result.problem) {
      set(moveProblem, result.problem)
      return
    }
    applyIssueChange(repo, {
      ...issue,
      labels: result.labels ?? withPriority(issue, priority).labels,
      state: result.state ?? issue.state
    })
  } catch (error) {
    set(moveProblem, requestProblem(error))
  } finally {
    set(moveBusy, null)
  }
}

async function createItem(kind: 'todo' | 'note'): Promise<void> {
  const current = read(snapshot)
  if (!current || read(createBusy) !== null) return
  const draft = kind === 'note' ? newNoteDraft : newTodoDraft
  const title = read(draft).trim()
  if (!title) return
  set(createBusy, kind)
  set(createProblem, null)
  try {
    const result = await plugin.request(
      'issues.create',
      { repo: current.repo, title, kind },
      { timeoutMs: 60_000 }
    )
    if (result.problem || !result.issue) {
      set(
        createProblem,
        result.problem ?? { code: 'create', message: '無法建立 Issue。', next: '請再試一次。' }
      )
      return
    }
    set(draft, '')
    recordPatch(current.repo, result.issue, true)
  } catch (error) {
    set(createProblem, requestProblem(error))
  } finally {
    set(createBusy, null)
  }
}

function isCurrentWorkspace(workspace: LinkedWorkspace): boolean {
  const path = read(activeWorkspacePath)
  if (path && workspace.path === path) return true
  const branch = read(activeBranch)
  return Boolean(branch && workspace.branch === branch)
}

function cachedList(workspaceId: string | null, state: IssueFilter): {
  value: IssuesSnapshot | null
  fresh: boolean
} {
  const value = listCache.get(listKey(workspaceId, state)) ?? null
  return {
    value,
    fresh: value !== null && Date.now() - value.fetchedAt < PANEL_CACHE_TTL
  }
}

function metaKey(repo: RepoRef): string {
  return `${repo.host}/${repo.owner}/${repo.name}`
}

async function loadRepoMeta(repo: RepoRef, refresh = false): Promise<void> {
  const key = metaKey(repo)
  const cached = metaCache.get(key)
  if (!refresh && cached && Date.now() - cached.fetchedAt < PANEL_CACHE_TTL) {
    metaRepoKey = key
    set(repoMeta, cached.meta)
    set(metaProblem, null)
    set(metaLoading, false)
    return
  }
  if (metaInFlight) return

  metaInFlight = true
  set(metaLoading, true)
  set(metaProblem, null)
  try {
    const response = await plugin.request('issues.repoMeta', { repo, refresh }, { timeoutMs: 60_000 })
    if (response.meta) {
      metaCache.set(key, { meta: response.meta, fetchedAt: Date.now() })
      metaRepoKey = key
      set(repoMeta, response.meta)
      set(metaProblem, response.problem ?? null)
    } else {
      if (cached) set(repoMeta, cached.meta)
      set(metaProblem, response.problem ?? { code: 'meta', message: '無法載入標籤與里程碑。' })
    }
  } catch (error) {
    if (cached) set(repoMeta, cached.meta)
    set(metaProblem, requestProblem(error))
  } finally {
    metaInFlight = false
    set(metaLoading, false)
  }
}

function updateDetailSnapshot(
  updater: (current: IssueDetailSnapshot) => IssueDetailSnapshot
): void {
  const current = read(detail)
  if (!current) return
  const next = updater(current)
  set(detail, next)
  const repo = read(snapshot)?.repo
  if (repo) detailCache.set(detailKey(repo, next.issue.number), next)
}

async function loadMoreComments(): Promise<void> {
  const current = read(detail)
  const repo = read(snapshot)?.repo
  if (!current || !repo || read(commentsLoading) || !current.commentsHasMore) return
  const page = Math.floor(current.comments.length / COMMENT_PAGE_SIZE) + 1
  set(commentsLoading, true)
  set(commentsProblem, null)
  try {
    const response = await plugin.request(
      'issues.comments',
      { repo, number: current.issue.number, page },
      { timeoutMs: 60_000 }
    )
    if (response.problem) {
      set(commentsProblem, response.problem)
      return
    }
    if (read(selected)?.number !== current.issue.number) return
    const existing = new Set(current.comments.map((comment) => comment.id))
    const merged = [
      ...current.comments,
      ...(response.comments ?? []).filter((comment) => !existing.has(comment.id))
    ]
    updateDetailSnapshot((detailValue) => ({
      ...detailValue,
      comments: merged,
      commentsHasMore: response.hasMore ?? false
    }))
  } catch (error) {
    set(commentsProblem, requestProblem(error))
  } finally {
    set(commentsLoading, false)
  }
}

async function runIssueAction(
  number: number,
  work: () => Promise<IssueActionResult>,
  onSuccess: () => void
): Promise<void> {
  if (actionInFlight || read(actionBusy)) return
  actionInFlight = true
  set(actionBusy, true)
  set(actionProblem, null)
  try {
    const result = await work()
    if (result.problem) {
      set(actionProblem, result.problem)
    } else if (read(selected)?.number === number) {
      onSuccess()
    }
  } catch (error) {
    set(actionProblem, requestProblem(error))
  } finally {
    actionInFlight = false
    set(actionBusy, false)
  }
}

function requestProblem(error: unknown): IssuesProblem {
  const value = error as { code?: unknown; message?: unknown }
  const code = typeof value?.code === 'string' ? value.code : 'request_failed'
  const message =
    typeof value?.message === 'string' && value.message.trim()
      ? value.message.trim()
      : '外掛背景程式沒有回應。'
  if (code === 'timeout') {
    return {
      code,
      message: 'GitHub 回應太久。',
      next: '請稍後再試一次。'
    }
  }
  if (code === 'capability_denied' || code === 'not_permitted') {
    return {
      code,
      message: '外掛缺少必要的權限。',
      next: '請到「設定 → 外掛」核准這個外掛，然後重新整理。'
    }
  }
  return { code, message, next: '請再試一次，或查看外掛紀錄。' }
}

function isPanelVisible(): boolean {
  return panelVisible ? read(panelVisible) : true
}

async function load(refresh = false): Promise<void> {
  if (!isPanelVisible()) {
    pendingRefresh = true
    if (!listInFlight) set(loading, false)
    return
  }
  void loadLinkedWorkspaces()
  if (listInFlight) {
    // One coalesced follow-up at most, even if a button was pressed several times.
    queuedList = true
    queuedListRefresh = queuedListRefresh || refresh
    requestSeq++
    return
  }

  pendingRefresh = false
  listInFlight = true
  const seq = ++requestSeq
  const requestedWorkspace = read(activeWorkspace)
  const requestedFilter = read(filter)
  const requestedLimit = read(limit)
  const requestedSignature = listKey(requestedWorkspace, requestedFilter)
  controller = new AbortController()
  set(loading, true)
  set(problem, null)

  try {
    const response = await plugin.request(
      'issues.list',
      {
        workspaceId: requestedWorkspace ?? undefined,
        filter: requestedFilter,
        search: read(searchQuery),
        sort: read(sort),
        assignedToMe: read(assignedToMe),
        createdByMe: read(createdByMe),
        label: read(labelFilter),
        assignee: read(assigneeFilter),
        milestone: read(milestoneFilter),
        limit: requestedLimit,
        refresh
      },
      { signal: controller.signal, timeoutMs: 60_000 }
    )
    if (seq !== requestSeq) return
    if (
      requestedWorkspace !== read(activeWorkspace) ||
      requestedFilter !== read(filter) ||
      requestedLimit !== read(limit) ||
      listKey(requestedWorkspace, requestedFilter) !== requestedSignature
    ) {
      queuedList = true
      queuedListRefresh = true
      return
    }
    if (response.snapshot) {
      listCache.set(requestedSignature, response.snapshot)
      set(snapshot, response.snapshot)
      if (response.snapshot.repoId !== undefined) {
        set(activeRepoId, response.snapshot.repoId ?? null)
      }
      set(problem, response.problem ?? null)
      // A fresh list is the cue that details may have changed too.
      if (refresh && response.snapshot.stale !== true) detailCache.clear()
    } else {
      set(snapshot, null)
      set(
        problem,
        response.problem ?? {
          code: 'empty',
          message: '背景程式沒有回傳任何 Issue。',
          next: '請試著重新整理。'
        }
      )
    }
  } catch (error) {
    if (seq !== requestSeq) return
    set(problem, requestProblem(error))
  } finally {
    listInFlight = false
    controller = null
    if (seq === requestSeq) set(loading, false)
    if (queuedList) {
      const nextRefresh = queuedListRefresh
      queuedList = false
      queuedListRefresh = false
      void load(nextRefresh)
    }
  }
}

async function loadDetail(
  issue: GitHubIssue,
  repo: RepoRef,
  refresh = false,
  commentsLimit?: number
): Promise<void> {
  if (!isPanelVisible()) {
    pendingRefresh = true
    if (!detailInFlight) set(detailLoading, false)
    return
  }
  if (detailInFlight) {
    queuedDetail = {
      issue,
      repo,
      refresh: refresh || (queuedDetail?.refresh ?? false)
    }
    detailSeq++
    return
  }

  pendingRefresh = false
  detailInFlight = true
  const seq = ++detailSeq
  const requestedComments = Math.max(
    COMMENT_PAGE_SIZE,
    commentsLimit ?? read(detail)?.comments.length ?? COMMENT_PAGE_SIZE
  )
  detailController = new AbortController()
  set(detailLoading, true)
  set(detailProblem, null)

  try {
    const response = await plugin.request(
      'issues.detail',
      { repo, number: issue.number, refresh, commentsLimit: requestedComments },
      { signal: detailController.signal, timeoutMs: 60_000 }
    )
    if (seq !== detailSeq) return
    if (response.detail) {
      detailCache.set(detailKey(repo, issue.number), response.detail)
      set(detail, response.detail)
      set(detailProblem, response.problem ?? null)
    } else {
      set(detail, null)
      set(
        detailProblem,
        response.problem ?? {
          code: 'empty',
          message: '背景程式沒有回傳這個 Issue。',
          next: '請再試一次。'
        }
      )
    }
  } catch (error) {
    if (seq !== detailSeq) return
    set(detailProblem, requestProblem(error))
  } finally {
    detailInFlight = false
    detailController = null
    if (seq === detailSeq) set(detailLoading, false)
    if (queuedDetail) {
      const next = queuedDetail
      queuedDetail = null
      void loadDetail(next.issue, next.repo, next.refresh)
    }
  }
}

function cancelListLoad(): void {
  requestSeq++
  queuedList = false
  queuedListRefresh = false
  set(loading, false)
}

function cancelDetailLoad(): void {
  detailSeq++
  queuedDetail = null
  set(detailLoading, false)
}

function clearDetail(): void {
  cancelDetailLoad()
  set(selected, null)
  set(detail, null)
  set(detailProblem, null)
  set(actionProblem, null)
  set(commentsLoading, false)
  set(commentsProblem, null)
  set(commentBody, '')
  set(commentPreview, false)
  set(replyingTo, null)
  set(editingComment, null)
  set(editingCommentBody, '')
  set(editingCommentPreview, false)
  set(deletingComment, null)
  set(pendingState, null)
  set(triageOpen, false)
  set(labelsOpen, false)
  set(milestoneOpen, false)
  set(metaProblem, null)
  set(startOpen, false)
  set(startProblem, null)
  set(startResult, null)
  set(editOpen, false)
  set(editPreview, false)
}

function showDetail(issue: GitHubIssue): void {
  const current = read(snapshot)
  if (!current) return
  set(selected, issue)
  set(detailProblem, null)
  set(actionProblem, null)
  set(commentsLoading, false)
  set(commentsProblem, null)
  set(commentBody, '')
  set(commentPreview, false)
  set(replyingTo, null)
  set(editingComment, null)
  set(editingCommentBody, '')
  set(editingCommentPreview, false)
  set(deletingComment, null)
  set(pendingState, null)
  set(triageOpen, false)
  set(labelsOpen, false)
  set(milestoneOpen, false)
  set(metaProblem, null)
  set(startOpen, false)
  set(startProblem, null)
  set(startResult, null)
  set(editOpen, false)
  set(editPreview, false)
  if (metaRepoKey !== metaKey(current.repo)) set(repoMeta, null)
  const cached = detailCache.get(detailKey(current.repo, issue.number))
  if (cached && Date.now() - cached.fetchedAt < PANEL_CACHE_TTL) {
    cancelDetailLoad()
    set(detail, cached)
    set(detailProblem, null)
    return
  }
  set(detail, cached ?? null)
  void loadDetail(issue, current.repo, false)
}

function applyQuery(): void {
  set(searchQuery, read(searchDraft).trim())
  set(limit, DEFAULT_LIMIT)
  const cached = cachedList(read(activeWorkspace), read(filter))
  if (cached.fresh) {
    cancelListLoad()
    set(snapshot, cached.value)
    set(problem, null)
    return
  }
  // Keep the current list on screen while the new query loads; clearing it here
  // causes the whole panel to jump to a loading state on every search.
  if (cached.value) set(snapshot, cached.value)
  void load(false)
}

function applySearch(): void {
  const next = read(searchDraft).trim()
  // Enter on the same text is a no-op unless the previous attempt failed.
  if (next === read(searchQuery) && !read(problem)) return
  set(searchQuery, next)
  set(limit, DEFAULT_LIMIT)
  const cached = cachedList(read(activeWorkspace), read(filter))
  if (cached.fresh) {
    cancelListLoad()
    set(snapshot, cached.value)
    set(problem, null)
    return
  }
  if (cached.value) set(snapshot, cached.value)
  void load(false)
}

function changeFilter(value: string): void {
  if (!isIssueFilter(value) || value === read(filter)) return
  clearDetail()
  set(filter, value)
  applyQuery()
}

function changeSort(value: string): void {
  if (!isIssueSort(value) || value === read(sort)) return
  set(sort, value)
  applyQuery()
}

function changeSearch(value: string): void {
  set(searchDraft, value)
}

function clearFilters(): void {
  set(assignedToMe, false)
  set(createdByMe, false)
  set(labelFilter, '')
  set(assigneeFilter, '')
  set(milestoneFilter, '')
  set(workspaceFilter, '')
  applyQuery()
}

function resetRepoFilters(): void {
  set(searchDraft, '')
  set(searchQuery, '')
  set(assignedToMe, false)
  set(createdByMe, false)
  set(labelFilter, '')
  set(assigneeFilter, '')
  set(milestoneFilter, '')
  set(workspaceFilter, '')
  set(filtersOpen, false)
}

function closeStartForm(): void {
  set(startOpen, false)
  set(startProblem, null)
  set(startResult, null)
  set(startPromptOpen, false)
  set(startPromptPreview, false)
}

function clearAllQuery(): void {
  set(searchDraft, '')
  set(searchQuery, '')
  clearFilters()
}

function loadMore(): void {
  set(limit, Math.min(MAX_VISIBLE, read(limit) + DEFAULT_LIMIT))
  void load(false)
}

async function loadSettings(): Promise<void> {
  try {
    const values = await settings.get()
    set(openLinksIn, values.openLinksIn === 'orca' ? 'orca' : 'system')
    set(orcaPlacement, values.orcaPlacement === 'tab' ? 'tab' : 'split')
    set(
      defaultAgent,
      typeof values.defaultAgent === 'string' ? values.defaultAgent.trim() : ''
    )
    set(
      defaultBaseBranch,
      values.defaultBaseBranch === 'repo' ? 'repo' : 'current'
    )
    set(
      promptClosing,
      typeof values.promptClosing === 'string'
        ? values.promptClosing
        : DEFAULT_PROMPT_CLOSING
    )
  } catch {
    // Keep the defaults when settings cannot be read.
  }
}

function issueWorkspaceName(issue: GitHubIssue): string {
  const slug = issue.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return `issue-${issue.number}${slug ? `-${slug}` : ''}`
}

async function loadAgents(force = false): Promise<void> {
  if (
    !force &&
    read(installedAgents) &&
    Date.now() - agentsLoadedAt < 60_000
  ) {
    return
  }
  set(agentsLoading, true)
  set(agentsProblem, null)
  try {
    const response = await plugin.request('agents.installed', {}, { timeoutMs: 30_000 })
    if (response.agents) {
      const previous = read(installedAgents)
      set(installedAgents, response.agents)
      agentsLoadedAt = Date.now()
      const current = read(startAgent)
      if (!previous || (current !== '' && !response.agents.some((agent) => agent.id === current))) {
        const preferred = read(defaultAgent)
        const fallback =
          response.agents.find((agent) => agent.id === preferred)?.id ??
          response.agents.find((agent) => agent.default)?.id ??
          ''
        set(startAgent, fallback)
      }
    } else {
      set(
        agentsProblem,
        response.problem ?? { code: 'agents', message: '無法載入已安裝的 agent。' }
      )
    }
  } catch (error) {
    set(agentsProblem, requestProblem(error))
  } finally {
    set(agentsLoading, false)
  }
}

function loadBranches(): void {
  const requestId = ++branchesRequestId
  set(branchesLoading, true)
  set(branchesProblem, null)
  set(baseBranches, null)
  set(baseCurrentBranch, null)
  void plugin
    .request(
      'branches.list',
      { workspaceId: read(activeWorkspace) ?? undefined },
      { timeoutMs: 15_000 }
    )
    .then((response) => {
      if (requestId !== branchesRequestId) return
      if (!response.branches) {
        set(
          branchesProblem,
          response.problem ?? {
            code: 'branches',
            message: '無法載入分支。',
            next: '請改為手動輸入基底分支。'
          }
        )
        return
      }
      set(baseBranches, response.branches)
      set(baseCurrentBranch, response.current ?? null)
      if (response.branches.length > 0) {
        const selected = read(startBase).trim()
        const keepRepoDefault =
          !selected && read(defaultBaseBranch) === 'repo'
        if (!keepRepoDefault && (!selected || !response.branches.includes(selected))) {
          set(
            startBase,
            response.current && response.branches.includes(response.current)
              ? response.current
              : response.branches[0] ?? ''
          )
        }
      } else {
        set(startBase, '')
      }
    })
    .catch((error) => {
      if (requestId === branchesRequestId) set(branchesProblem, requestProblem(error))
    })
    .finally(() => {
      if (requestId === branchesRequestId) set(branchesLoading, false)
    })
}

async function loadLinkedWorkspaces(force = false): Promise<void> {
  if (!isPanelVisible() || linkedInFlight) return
  if (!force && Date.now() - linkedLoadedAt < 5_000) return
  linkedInFlight = true
  try {
    const response = await plugin.request(
      'workspaces.linked',
      { workspaceId: read(activeWorkspace) ?? undefined },
      { timeoutMs: 30_000 }
    )
    if (response.workspaces) {
      set(linkedWorkspaces, response.workspaces)
      linkedLoadedAt = Date.now()
    }
  } catch {
    // Keep the last known links when Orca cannot answer.
  } finally {
    linkedInFlight = false
  }
}

function openWorkspacePath(path: string): void {
  if (!path) return
  set(workspaceProblem, null)
  void plugin
    .request('work.open', { path }, { timeoutMs: 30_000 })
    .then((result) => {
      if (result.problem) set(workspaceProblem, result.problem)
      else void loadLinkedWorkspaces(true)
    })
    .catch((error) => set(workspaceProblem, requestProblem(error)))
}

function openWorkspace(workspace: LinkedWorkspace): void {
  openWorkspacePath(workspace.path)
}

function openEditIssue(): void {
  const current = read(detail)
  if (!current) return
  set(editOpen, true)
  set(editTitle, current.issue.title)
  set(editBody, current.issue.body)
  set(editPreview, false)
  set(actionProblem, null)
  set(triageOpen, false)
  set(labelsOpen, false)
  set(milestoneOpen, false)
  set(startOpen, false)
}

function saveIssueEdit(): void {
  const current = read(detail)
  const repo = read(snapshot)?.repo
  if (!current || !repo || read(actionBusy)) return
  const title = read(editTitle).trim()
  const body = read(editBody)
  if (!title) {
    set(actionProblem, {
      code: 'invalid_issue',
      message: '請輸入 Issue 標題。',
      next: '說明可以留空。'
    })
    return
  }
  const number = current.issue.number
  void runIssueAction(
    number,
    () => plugin.request('issues.update', { repo, number, title, body }),
    () => {
      updateDetailSnapshot((currentDetailValue) => ({
        ...currentDetailValue,
        issue: {
          ...currentDetailValue.issue,
          title,
          body
        }
      }))
      set(editOpen, false)
      void load(true)
    }
  )
}

function openStartWork(): void {
  const currentDetail = read(detail)
  const issue = currentDetail?.issue ?? read(selected)
  if (!issue) return
  set(startOpen, true)
  set(startProblem, null)
  set(startResult, null)
  set(startPromptOpen, false)
  set(startPromptText, currentDetail?.issue.body ?? '')
  set(startPromptPreview, false)
  set(editOpen, false)
  set(editPreview, false)
  const cachedAgents = read(installedAgents)
  if (cachedAgents && !read(startAgent)) {
    const preferred = read(defaultAgent)
    set(
      startAgent,
      cachedAgents.find((agent) => agent.id === preferred)?.id ??
        cachedAgents.find((agent) => agent.default)?.id ??
        ''
    )
  }
  set(startName, issueWorkspaceName(issue))
  set(
    startBase,
    read(defaultBaseBranch) === 'repo' ? '' : read(activeBranch) ?? ''
  )
  void loadAgents()
  void loadBranches()
}

function startIssue(): void {
  const current = read(detail)
  const repo = read(snapshot)?.repo
  if (!current || !repo || startWorkInFlight || read(startBusy) || read(startResult)) return
  const name = read(startName).trim()
  if (!name) {
    set(startProblem, {
      code: 'invalid_workspace_name',
      message: '請輸入工作區名稱。',
      next: '請使用英文字母、數字、連字號或底線。'
    })
    return
  }

  const agent = read(startAgent)
  if (!agent) {
    set(startProblem, {
      code: 'agent_required',
      message: '請選擇要啟動的 agent。',
      next: '請在 Agent 欄位選一個已安裝的 agent。'
    })
    return
  }

  set(startBusy, true)
  startWorkInFlight = true
  set(startProblem, null)
  set(startResult, null)
  set(createdPrompt, null)
  void plugin
    .request(
      'work.start',
      {
        workspaceId: read(activeWorkspace) ?? undefined,
        repo,
        issue: {
          number: current.issue.number,
          title: current.issue.title,
          body: current.issue.body,
          url: current.issue.url,
          labels: current.issue.labels.map((label) => label.name),
          milestone: current.issue.milestone?.title ?? null
        },
        name,
        ...(read(startBase).trim() ? { baseBranch: read(startBase).trim() } : {}),
        agent,
        promptBody: read(startPromptText),
        promptClosing: read(promptClosing)
      },
      { timeoutMs: 120_000 }
    )
    .then((response) => {
      if (response.problem) {
        set(startProblem, response.problem)
        return
      }
      set(startResult, response.worktree ?? {})
      if (response.agentProblem) {
        set(createdPrompt, {
          issueNumber: current.issue.number,
          name,
          path: response.worktree?.path ?? '',
          workspaceId: response.worktree?.workspaceId ?? '',
          prompt: response.prompt ?? '',
          agentProblem: response.agentProblem
        })
      }
      set(startOpen, false)
      void loadLinkedWorkspaces(true)
      if (response.worktree?.path) openWorkspacePath(response.worktree.path)
    })
    .catch((error) => set(startProblem, requestProblem(error)))
    .finally(() => {
      startWorkInFlight = false
      set(startBusy, false)
    })
}

function openIssue(url: string): void {
  set(browserProblem, null)
  if (read(openLinksIn) === 'orca') {
    void plugin
      .request(
        'browser.open',
        {
          url,
          placement: read(orcaPlacement),
          workspaceId: read(activeWorkspace) ?? undefined
        },
        { timeoutMs: 45_000 }
      )
      .then((result) => {
        if (result.problem) set(browserProblem, result.problem)
      })
      .catch((error) => set(browserProblem, requestProblem(error)))
    return
  }
  void shell.openExternal(url).catch(() => {
    // The person can still open the issue from the URL in GitHub.
  })
}

function refreshFocused(): void {
  void loadLinkedWorkspaces()
  const issue = read(selected)
  const current = read(snapshot)
  if (issue && current) {
    void loadDetail(issue, current.repo, true)
    return
  }
  void load(true)
}

function noteVisibility(visible: boolean): void {
  if (visible === wasVisible) return
  wasVisible = visible
  if (!visible) {
    if (focusTimer) {
      clearTimeout(focusTimer)
      focusTimer = null
    }
    return
  }
  const mustRefresh = pendingRefresh
  if (!mustRefresh && Date.now() - lastFocusRefresh < FOCUS_REFRESH_THROTTLE) return
  lastFocusRefresh = Date.now()
  if (focusTimer) clearTimeout(focusTimer)
  focusTimer = setTimeout(() => {
    focusTimer = null
    refreshFocused()
  }, 25)
}

function applyDifferentRepo(next: string | null): void {
  clearDetail()
  resetRepoFilters()
  set(newTodoDraft, '')
  set(newNoteDraft, '')
  set(createProblem, null)
  set(moveProblem, null)
  set(linkedWorkspaces, null)
  set(workspaceProblem, null)
  linkedLoadedAt = 0
  void loadLinkedWorkspaces(true)
  const cached = cachedList(next, read(filter))
  if (cached.fresh) {
    cancelListLoad()
    set(snapshot, cached.value)
    set(problem, null)
    return
  }
  set(snapshot, cached.value)
  void load(false)
}

function applySameRepo(): void {
  closeStartForm()
  void loadLinkedWorkspaces(true)
  const current = read(snapshot)
  if (current && Date.now() - current.fetchedAt >= PANEL_CACHE_TTL) {
    void load(false)
  }
  const selectedIssue = read(selected)
  const openDetail = read(detail)
  if (
    current &&
    selectedIssue &&
    openDetail &&
    Date.now() - openDetail.fetchedAt >= PANEL_CACHE_TTL
  ) {
    void loadDetail(selectedIssue, current.repo, false)
  }
}

export function setup(ctx: PanelContext): void {
  panelVisible = ctx.visible
  wasVisible = read(ctx.visible)
  lastFocusRefresh = 0
  pendingRefresh = false
  set(startOpen, false)
  set(startBusy, false)
  set(startProblem, null)
  set(startResult, null)
  set(startPromptOpen, false)
  set(startPromptText, '')
  set(startPromptPreview, false)
  set(createdPrompt, null)
  startWorkInFlight = false
  set(agentsProblem, null)
  branchesRequestId += 1
  set(baseBranches, null)
  set(baseCurrentBranch, null)
  set(branchesLoading, false)
  set(branchesProblem, null)
  set(linkedWorkspaces, null)
  set(workspaceProblem, null)
  linkedInFlight = false
  linkedLoadedAt = 0
  if (linkedTimer) clearInterval(linkedTimer)
  linkedTimer = setInterval(() => {
    if (isPanelVisible() && (read(linkedWorkspaces)?.length ?? 0) > 0) {
      void loadLinkedWorkspaces(true)
    }
  }, 20_000)
  void loadSettings()
  ctx.subscriptions.push(settings.onDidChange(() => void loadSettings()))
  listInFlight = false
  queuedList = false
  queuedListRefresh = false
  detailInFlight = false
  queuedDetail = null
  listCache.clear()
  detailCache.clear()
  metaCache.clear()
  metaRepoKey = null
  metaInFlight = false
  actionInFlight = false
  set(actionBusy, false)
  set(repoMeta, null)
  set(metaProblem, null)
  set(workspaceFilter, '')
  if (!isIssueFilter(read(filter))) set(filter, 'all')
  set(createBusy, null)
  set(createProblem, null)
  set(moveBusy, null)
  set(moveProblem, null)

  ctx.subscriptions.push(
    on('workspace.changed', ({ context }) => {
      const next = context?.workspaceId ?? null
      if (next === read(activeWorkspace)) return
      const seq = ++workspaceChangeSeq
      set(activeWorkspace, next)
      set(activeBranch, context?.branch ?? null)
      closeStartForm()
      if (!next) {
        set(activeRepoId, null)
        set(activeWorkspacePath, null)
        applyDifferentRepo(null)
        return
      }
      void plugin
        .request('workspace.repo', { workspaceId: next }, { timeoutMs: 15_000 })
        .then((identity) => {
          if (seq !== workspaceChangeSeq) return
          set(activeWorkspacePath, identity.path ?? null)
          const current = read(snapshot)
          const currentKey = repoIdentity(current?.repo)
          const nextKey = repoIdentity(identity.repo)
          const currentRepoId = read(activeRepoId) ?? current?.repoId ?? null
          const nextRepoId = identity.repoId ?? null
          set(activeRepoId, nextRepoId)
          const keysConflict = Boolean(
            currentKey && nextKey && currentKey !== nextKey
          )
          const sameById = Boolean(
            currentRepoId &&
              nextRepoId &&
              currentRepoId === nextRepoId &&
              !keysConflict
          )
          const sameByKey = Boolean(
            (!currentRepoId || !nextRepoId) &&
              currentKey &&
              nextKey &&
              currentKey === nextKey
          )
          if (sameById || sameByKey) {
            applySameRepo()
            return
          }
          applyDifferentRepo(next)
        })
        .catch(() => {
          if (seq !== workspaceChangeSeq) return
          set(activeRepoId, null)
          set(activeWorkspacePath, null)
          applyDifferentRepo(next)
        })
    })
  )
  ctx.subscriptions.push(
    on('workspace.created', () => {
      void loadLinkedWorkspaces(true)
    })
  )
  ctx.subscriptions.push(
    on('workspace.removed', () => {
      void loadLinkedWorkspaces(true)
    })
  )
  ctx.subscriptions.push({
    dispose: () => {
      workspaceChangeSeq += 1
      controller?.abort()
      detailController?.abort()
      if (focusTimer) clearTimeout(focusTimer)
      focusTimer = null
      if (linkedTimer) clearInterval(linkedTimer)
      linkedTimer = null
      panelVisible = null
    }
  })

  void host
    .call('workspace.readContext')
    .then((context) => {
      set(activeWorkspace, context?.workspaceId ?? null)
      set(activeBranch, context?.branch ?? null)
      set(activeRepoId, null)
      set(activeWorkspacePath, null)
      linkedLoadedAt = 0
      void loadLinkedWorkspaces(true)
      void plugin
        .request(
          'workspace.repo',
          { workspaceId: context?.workspaceId ?? undefined },
          { timeoutMs: 15_000 }
        )
        .then((identity) => {
          if (read(activeWorkspace) === (context?.workspaceId ?? null)) {
            set(activeRepoId, identity.repoId ?? null)
            set(activeWorkspacePath, identity.path ?? null)
          }
        })
        .catch(() => {
          // The issue list response also carries the repo id when available.
        })
      const cached = cachedList(context?.workspaceId ?? null, read(filter))
      if (cached.value?.repoId) set(activeRepoId, cached.value.repoId)
      if (cached.fresh) {
        cancelListLoad()
        set(snapshot, cached.value)
        set(problem, null)
        return
      }
      set(snapshot, cached.value)
      // Opening the panel is a focus: show any cached rows and revalidate in the background.
      return load(true)
    })
    .catch((error) => {
      set(problem, requestProblem(error))
      set(loading, false)
    })
}

function workspaceStateLabel(state: LinkedWorkspaceState): string {
  switch (state) {
    case 'working':
      return '進行中'
    case 'needs-input':
      return '需要輸入'
    case 'done':
      return '已完成'
    case 'active':
      return '使用中'
    case 'inactive':
      return '閒置'
    default:
      return '已連結'
  }
}

function workspaceStateTone(
  state: LinkedWorkspaceState
): 'accent' | 'success' | 'warning' | 'neutral' {
  switch (state) {
    case 'working':
    case 'active':
      return 'accent'
    case 'needs-input':
      return 'warning'
    case 'done':
      return 'success'
    default:
      return 'neutral'
  }
}

function workspaceStateRank(state: LinkedWorkspaceState): number {
  switch (state) {
    case 'needs-input':
      return 6
    case 'working':
      return 5
    case 'done':
      return 4
    case 'active':
      return 3
    case 'inactive':
      return 1
    default:
      return 0
  }
}

function workspaceRank(workspace: LinkedWorkspace): number {
  return workspace.merged ? 2 : workspaceStateRank(workspace.state)
}

function linkedAgentStateLabel(state: LinkedAgentState): string {
  switch (state) {
    case 'working':
      return '進行中'
    case 'blocked':
      return '受阻'
    case 'waiting':
      return '等待中'
    case 'done':
      return '已完成'
  }
}

type LinkedAgentSummary = {
  state: LinkedAgentState
  label: string
  tone: 'accent' | 'success' | 'warning'
  tooltip: string
}

function linkedAgentSummary(agents: LinkedAgent[] | undefined): LinkedAgentSummary | null {
  if (!agents || agents.length === 0) return null
  const needsYou = agents.some(
    (agent) => agent.state === 'blocked' || agent.state === 'waiting'
  )
  const working = agents.some((agent) => agent.state === 'working')
  const state: LinkedAgentState = needsYou ? 'waiting' : working ? 'working' : 'done'
  const label =
    agents.length === 1
      ? state === 'waiting'
        ? 'Agent 需要你'
        : `Agent ${linkedAgentStateLabel(state)}`
      : `${agents.length} 個 agent · ${state === 'waiting' ? '需要你' : linkedAgentStateLabel(state)}`
  const tooltip = agents
    .map((agent) => {
      const name = agent.kind ?? 'Agent'
      const title = agent.title ? ` · ${agent.title}` : ''
      return `${name} · ${linkedAgentStateLabel(agent.state)}${title}`
    })
    .join('\n')
  return {
    state,
    label,
    tone: state === 'waiting' ? 'warning' : state === 'working' ? 'accent' : 'success',
    tooltip
  }
}

function primaryWorkspace(workspaces: LinkedWorkspace[]): LinkedWorkspace | null {
  let best: LinkedWorkspace | null = null
  for (const workspace of workspaces) {
    if (!best) {
      best = workspace
      continue
    }
    const rank = workspaceRank(workspace)
    const bestRank = workspaceRank(best)
    if (
      rank > bestRank ||
      (rank === bestRank &&
        (workspace.lastActivityAt ?? 0) > (best.lastActivityAt ?? 0))
    ) {
      best = workspace
    }
  }
  return best
}

type WorkspaceStatus = {
  label: string
  tone: 'accent' | 'success' | 'warning' | 'neutral'
  tooltip: string
  icon: 'agent' | 'branch' | 'check'
  merged: boolean
}

function linkedPullRequestTooltip(pullRequest: LinkedPullRequest): string {
  return `PR #${pullRequest.number} 已合併 · ${pullRequest.title}`
}

function mergedWorkspacesStatus(workspaces: LinkedWorkspace[]): WorkspaceStatus {
  return {
    label: '已合併',
    tone: 'success',
    tooltip:
      workspaces
        .map((workspace) =>
          workspace.pullRequest
            ? linkedPullRequestTooltip(workspace.pullRequest)
            : `${workspace.name} · 已合併`
        )
        .join('\n') || '已合併',
    icon: 'check',
    merged: true
  }
}

function workspaceStatus(workspace: LinkedWorkspace): WorkspaceStatus {
  if (workspace.merged) {
    return {
      label: '已合併',
      tone: 'success',
      tooltip: workspace.pullRequest
        ? linkedPullRequestTooltip(workspace.pullRequest)
        : `${workspace.name} · 已合併`,
      icon: 'check',
      merged: true
    }
  }
  const agentSummary = linkedAgentSummary(workspace.agents)
  if (agentSummary) {
    return {
      label: agentSummary.label,
      tone: agentSummary.tone,
      tooltip: `${workspace.name}\n${agentSummary.tooltip}`,
      icon: 'agent',
      merged: false
    }
  }
  return {
    label: workspaceStateLabel(workspace.state),
    tone: workspaceStateTone(workspace.state),
    tooltip: `${workspace.name} · ${workspaceStateLabel(workspace.state)}`,
    icon: 'branch',
    merged: false
  }
}

function StatusDot({ status }: { status: TodoStatus }) {
  return (
    <Box width={8} height={8} radius="full" background={STATUS_INFO[status].fill} shrink={false} />
  )
}

function StatusRing({ status }: { status: TodoStatus }) {
  const info = STATUS_INFO[status]
  return (
    <Box
      width={14}
      height={14}
      radius="full"
      border={status === 'todo' ? true : info.tone}
      background={status === 'done' ? 'success' : 'none'}
      shrink={false}
    />
  )
}

/** Priority, other labels and checklist progress, as in a Todo Kanso row. */
function IssueChips({ issue, maxLabels = 3 }: { issue: GitHubIssue; maxLabels?: number }) {
  const priority = priorityOf(issue)
  const labels = otherLabels(issue.labels)
  const shown = labels.slice(0, maxLabels)
  if (!priority && shown.length === 0 && !issue.checklist) return null
  return (
    <Row gap="xs" align="center" wrap>
      {priority && (
        <Badge tone={PRIORITY_INFO[priority].tone}>{PRIORITY_INFO[priority].name}</Badge>
      )}
      {shown.map((label) => (
        <Badge key={label.name} tone={label.tone}>
          {label.name}
        </Badge>
      ))}
      {labels.length > shown.length && (
        <Text muted size="xs">
          {`+${labels.length - shown.length}`}
        </Text>
      )}
      {issue.checklist && (
        <Text
          muted={issue.checklist.done < issue.checklist.total}
          tone={issue.checklist.done === issue.checklist.total ? 'success' : undefined}
          size="xs"
        >
          {`✓ ${issue.checklist.done}/${issue.checklist.total}`}
        </Text>
      )}
    </Row>
  )
}

function ProgressSummary({ issues }: { issues: GitHubIssue[] }) {
  const progress = summarizeProgress(issues)
  if (progress.total === 0) return null
  const segments = progressSegments(progress)
  return (
    <Stack gap="xs">
      <Box direction="row" gap="xs" height={6} width="100%">
        {segments.map((segment) => (
          <Box
            key={segment.status}
            width={`${segment.percent}%`}
            height={6}
            radius="full"
            background={STATUS_INFO[segment.status].fill}
          />
        ))}
      </Box>
      <Row justify="between" align="center" gap="sm" wrap>
        <Text muted size="xs">
          {`${progress.total} 件完成 ${progress.done} 件・${progress.percent}%`}
        </Text>
        <Row gap="sm" align="center" wrap>
          {PROGRESS_ORDER.map((status) => (
            <Row key={status} gap="xs" align="center">
              <StatusDot status={status} />
              <Text muted size="xs">
                {`${STATUS_INFO[status].name} ${progress.counts[status]}`}
              </Text>
            </Row>
          ))}
        </Row>
      </Row>
    </Stack>
  )
}

function TodoProblems() {
  const currentCreateProblem = read(createProblem)
  const currentMoveProblem = read(moveProblem)
  return (
    <>
      {currentCreateProblem && (
        <Callout tone="danger" title="無法建立">
          <Stack gap="xs">
            <Text size="xs">{currentCreateProblem.message}</Text>
            <Row justify="end">
              <Button variant="ghost" size="xs" onPress={() => set(createProblem, null)}>
                知道了
              </Button>
            </Row>
          </Stack>
        </Callout>
      )}
      {currentMoveProblem && (
        <Callout tone="danger" title="無法更新狀態或優先度">
          <Stack gap="xs">
            <Text size="xs">{currentMoveProblem.message}</Text>
            <Row justify="end">
              <Button variant="ghost" size="xs" onPress={() => set(moveProblem, null)}>
                知道了
              </Button>
            </Row>
          </Stack>
        </Callout>
      )}
    </>
  )
}

function StatusGroupHeader({ status, count }: { status: TodoStatus; count: number }) {
  return (
    <Row gap="xs" align="center">
      <StatusDot status={status} />
      <Text size="xs" weight="semibold">
        {STATUS_INFO[status].name}
      </Text>
      <Text muted size="xs">
        {count}
      </Text>
    </Row>
  )
}

function BoardCard({ issue, status }: { issue: GitHubIssue; status: TodoStatus }) {
  const { previous, next } = neighbourStatuses(status)
  const busy = read(moveBusy) !== null
  return (
    <Box border radius="md" padding="sm" background="card" gap="xs">
      <List label={`Issue #${issue.number}`}>
        <ListItem onPress={() => showDetail(issue)}>
          <Stack gap="xs">
            <Text size="xs" weight="semibold" muted={status === 'done'}>
              {issue.title}
            </Text>
            <IssueChips issue={issue} maxLabels={2} />
            <Text muted size="xs">
              #{issue.number}
            </Text>
          </Stack>
        </ListItem>
      </List>
      <Row justify="between" align="center" gap="xs">
        {previous ? (
          <Button
            variant="ghost"
            size="xs"
            disabled={busy}
            tooltip={`把 #${issue.number} 移到「${STATUS_INFO[previous].name}」`}
            onPress={() => void changeIssueStatus(issue, previous)}
          >
            {`← ${STATUS_INFO[previous].name}`}
          </Button>
        ) : (
          <Box />
        )}
        {read(moveBusy) === issue.number && <Spinner label="正在移動" labelHidden />}
        {next && (
          <Button
            variant="ghost"
            size="xs"
            disabled={busy}
            tooltip={`把 #${issue.number} 移到「${STATUS_INFO[next].name}」`}
            onPress={() => void changeIssueStatus(issue, next)}
          >
            {`${STATUS_INFO[next].name} →`}
          </Button>
        )}
      </Row>
    </Box>
  )
}

/** Five columns; scrolls sideways when the sidebar is narrower than the board. */
function BoardView({ issues }: { issues: GitHubIssue[] }) {
  const groups = groupByStatus(issues)
  return (
    <Box direction="row" gap="sm" scroll="x" align="start">
      {STATUS_ORDER.map((status) => (
        <Box
          key={status}
          width={208}
          shrink={false}
          background="muted"
          radius="md"
          padding="sm"
          gap="sm"
        >
          <StatusGroupHeader status={status} count={groups[status].length} />
          {groups[status].length === 0 ? (
            <Text muted size="xs">
              沒有項目
            </Text>
          ) : (
            groups[status].map((issue) => (
              <BoardCard key={issue.number} issue={issue} status={status} />
            ))
          )}
        </Box>
      ))}
    </Box>
  )
}

function NotesSection({ notes, canCreate }: { notes: GitHubIssue[]; canCreate: boolean }) {
  const draft = read(newNoteDraft)
  const creating = read(createBusy) === 'note'
  return (
    <Stack gap="sm">
      <Separator />
      <Row justify="between" align="center">
        <Row gap="xs" align="center">
          <Text size="xs" weight="semibold">
            筆記
          </Text>
          <Text muted size="xs">
            {notes.length}
          </Text>
        </Row>
        {creating && (
          <Box width={24} height={24} align="center" justify="center" shrink={false}>
            <Spinner label="正在建立筆記" labelHidden />
          </Box>
        )}
      </Row>
      <Input
        label="新增筆記"
        labelHidden
        placeholder="＋ 新增筆記（按 Enter 在 GitHub 建立）"
        value={draft}
        disabled={!canCreate || creating}
        maxLength={256}
        onChange={(value) => set(newNoteDraft, value)}
        onSubmit={() => void createItem('note')}
      />
      {notes.length === 0 ? (
        <Text muted size="xs">
          筆記是帶「筆記」標籤的 Issue，不算進待辦進度。
        </Text>
      ) : (
        <List label="筆記">
          {notes.map((note) => (
            <ListItem key={note.number} onPress={() => showDetail(note)}>
              <Stack gap="xs">
                <Text size="xs" weight="medium" muted={note.state === 'closed'}>
                  {note.title}
                </Text>
                <Text muted size="xs">
                  #{note.number} · 建立於 <RelativeTime at={note.createdAt} />
                </Text>
              </Stack>
            </ListItem>
          ))}
        </List>
      )}
    </Stack>
  )
}

/** Kanso-style status and priority pills for the issue detail view. */
function TodoControls({ issue, disabled }: { issue: GitHubIssue; disabled: boolean }) {
  if (isNote(issue)) {
    return (
      <Text muted size="xs">
        這是筆記（帶「筆記」標籤），不算進待辦進度。
      </Text>
    )
  }
  const status = statusOf(issue)
  const priority = priorityOf(issue)
  const busy = read(moveBusy) !== null
  return (
    <Stack gap="xs">
      <Row gap="xs" align="center" wrap>
        <Text muted size="xs">
          狀態
        </Text>
        {STATUS_ORDER.map((option) => (
          <Button
            key={option}
            variant={option === status ? 'solid' : 'outline'}
            tone={STATUS_INFO[option].tone}
            size="xs"
            disabled={disabled || busy}
            tooltip={
              option === 'done'
                ? '設為完成，並關閉這個 Issue'
                : status === 'done'
                  ? `設為「${STATUS_INFO[option].name}」，並重新開啟這個 Issue`
                  : `設為「${STATUS_INFO[option].name}」`
            }
            onPress={() => void changeIssueStatus(issue, option)}
          >
            {STATUS_INFO[option].name}
          </Button>
        ))}
        {read(moveBusy) === issue.number && <Spinner label="正在更新" labelHidden />}
      </Row>
      <Row gap="xs" align="center" wrap>
        <Text muted size="xs">
          優先
        </Text>
        <Button
          variant={priority === null ? 'solid' : 'outline'}
          size="xs"
          disabled={disabled || busy}
          onPress={() => void changeIssuePriority(issue, null)}
        >
          未定
        </Button>
        {PRIORITY_ORDER.map((option) => (
          <Button
            key={option}
            variant={option === priority ? 'solid' : 'outline'}
            tone={PRIORITY_INFO[option].tone}
            size="xs"
            disabled={disabled || busy}
            onPress={() => void changeIssuePriority(issue, option)}
          >
            {PRIORITY_INFO[option].name}
          </Button>
        ))}
      </Row>
    </Stack>
  )
}

function IssueRow({
  issue,
  last,
  workspaces
}: {
  issue: GitHubIssue
  last: boolean
  workspaces: LinkedWorkspace[]
}) {
  const primary = primaryWorkspace(workspaces)
  const allMerged =
    workspaces.length > 0 && workspaces.every((workspace) => workspace.merged === true)
  const primaryStatus = primary ? workspaceStatus(primary) : null
  const status = allMerged ? mergedWorkspacesStatus(workspaces) : primaryStatus
  const statusTone = status?.tone ?? 'neutral'
  const statusLabel = allMerged
    ? '已合併'
    : workspaces.length > 1
      ? `${workspaces.length} 個工作區`
      : status?.label ?? ''
  const statusTooltip = status
    ? workspaces.length > 1 && !allMerged
      ? `${workspaces.length} 個工作區\n${status.tooltip}`
      : status.tooltip
    : '開啟工作區'
  const mergedPr = allMerged
    ? workspaces.find((workspace) => workspace.merged && workspace.pullRequest)
        ?.pullRequest ?? null
    : primaryStatus?.merged
      ? primary?.pullRequest ?? null
      : null
  const statusIcon = allMerged ? 'check' : status?.icon ?? 'branch'
  const statusLabelText = mergedPr
    ? `在 GitHub 開啟已合併的 PR #${mergedPr.number}`
    : `開啟 Issue #${issue.number} 的工作區`
  const todoStatus = statusOf(issue)
  return (
    <Stack gap="sm">
      <Row gap="xs" align="center">
        <Box grow>
          <List label={`Issue #${issue.number}`}>
            <ListItem onPress={() => showDetail(issue)}>
              <Row gap="sm" align="start">
                <StatusRing status={todoStatus} />
                <Stack gap="xs">
                  <Text size="xs" weight="semibold" muted={todoStatus === 'done'}>
                    {issue.title}
                  </Text>
                  <IssueChips issue={issue} />
                  <Row gap="xs" align="center" wrap>
                    <Text muted size="xs">
                      #{issue.number} {issue.author ?? '未知'}{' '}
                      {issue.state === 'closed' ? '關閉於' : '開啟於'}{' '}
                      <RelativeTime at={issue.state === 'closed' ? issue.updatedAt : issue.createdAt} />
                    </Text>
                    {issue.comments > 0 && (
                      <Text muted size="xs">
                        · {issue.comments} 則留言
                      </Text>
                    )}
                    {primary && <Badge tone={statusTone}>{statusLabel}</Badge>}
                  </Row>
                </Stack>
              </Row>
            </ListItem>
          </List>
        </Box>
        {primary && (
          <IconButton
            icon={statusIcon}
            label={statusLabelText}
            tooltip={statusTooltip}
            size="xs"
            variant="ghost"
            tone={statusTone}
            onPress={() =>
              mergedPr ? openIssue(mergedPr.url) : openWorkspace(primary)
            }
          />
        )}
        <IconButton
          icon="open-external"
          label={`在 GitHub 開啟 Issue #${issue.number}`}
          tooltip="在 GitHub 開啟"
          size="xs"
          variant="ghost"
          onPress={() => openIssue(issue.url)}
        />
      </Row>
      {!last && <Separator />}
    </Stack>
  )
}

function Avatar({ name }: { name: string | null }) {
  const initial = (name ?? '?').trim().charAt(0).toUpperCase() || '?'
  return (
    <Box
      width={24}
      height={24}
      radius="full"
      background="muted"
      align="center"
      justify="center"
      shrink={false}
    >
      <Text size="xs" weight="medium">
        {initial}
      </Text>
    </Box>
  )
}

function IssueListView() {
  const current = read(snapshot)
  const currentProblem = read(problem)
  const busy = read(loading)
  const currentFilter = read(filter)
  const currentLimit = read(limit)
  const currentSearch = read(searchDraft)
  const currentSort = read(sort)
  const currentAssignedToMe = read(assignedToMe)
  const currentCreatedByMe = read(createdByMe)
  const currentLabel = read(labelFilter)
  const currentAssignee = read(assigneeFilter)
  const currentMilestone = read(milestoneFilter)
  const currentWorkspaceFilter = read(workspaceFilter)
  const currentFiltersOpen = read(filtersOpen)
  const currentMeta = read(repoMeta)
  const currentMetaLoading = read(metaLoading)
  const currentMetaProblem = read(metaProblem)
  const currentLinkedWorkspaces = read(linkedWorkspaces)
  const linkedByIssue = new Map<number, LinkedWorkspace[]>()
  for (const workspace of currentLinkedWorkspaces ?? []) {
    const rows = linkedByIssue.get(workspace.issueNumber) ?? []
    rows.push(workspace)
    linkedByIssue.set(workspace.issueNumber, rows)
  }
  const currentView = read(viewMode)
  const currentTodoDraft = read(newTodoDraft)
  const creatingTodo = read(createBusy) === 'todo'
  const visibleIssues = (current ? patchedIssues(current) : []).filter((issue) => {
    const workspaces = linkedByIssue.get(issue.number) ?? []
    switch (currentWorkspaceFilter) {
      case 'has':
        return workspaces.length > 0
      case 'working':
        return workspaces.some(
          (workspace) => workspace.merged !== true && workspace.state === 'working'
        )
      case 'needs-input':
        return workspaces.some(
          (workspace) => workspace.merged !== true && workspace.state === 'needs-input'
        )
      case 'merged':
        return (
          workspaces.length > 0 &&
          workspaces.every((workspace) => workspace.merged === true)
        )
      default:
        return true
    }
  })
  const todoIssues = visibleIssues.filter((issue) => !isNote(issue))
  const noteIssues = visibleIssues.filter((issue) => isNote(issue))
  const todoGroups = groupByStatus(todoIssues)
  const count = visibleIssues.length
  const hasMore = current?.hasMore === true
  const countLabel =
    currentWorkspaceFilter || current?.totalCount === undefined
      ? `${count}${hasMore ? '+' : ''}`
      : String(current.totalCount)
  const activeFilterCount =
    (currentAssignedToMe ? 1 : 0) +
    (currentCreatedByMe ? 1 : 0) +
    (currentLabel ? 1 : 0) +
    (currentAssignee ? 1 : 0) +
    (currentMilestone ? 1 : 0) +
    (currentWorkspaceFilter ? 1 : 0)
  const hasAnyFilter = Boolean(read(searchQuery).trim()) || activeFilterCount > 0
  const repoLabel = current
    ? `${current.repo.owner}/${current.repo.name}${
        current.repo.host === 'github.com' ? '' : ` · ${current.repo.host}`
      }`
    : busy
      ? '正在偵測儲存庫…'
      : '未偵測到儲存庫'

  const repoIssuesUrl = current
    ? `https://${current.repo.host}/${current.repo.owner}/${current.repo.name}/issues`
    : null

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Stack gap="xs">
          <Heading level={3}>Issue 清單</Heading>
          <Row gap="xs" align="center">
            <Text muted size="xs">
              {repoLabel}
            </Text>
            {repoIssuesUrl && (
              <IconButton
                icon="open-external"
                label="在 GitHub 開啟 Issue 清單"
                tooltip="在 GitHub 開啟 Issue 清單"
                size="xs"
                variant="ghost"
                onPress={() => openIssue(repoIssuesUrl)}
              />
            )}
          </Row>
        </Stack>
        <Row gap="xs" align="center">
          <Badge tone="accent">{countLabel}</Badge>
          {busy ? (
            <Box width={24} height={24} align="center" justify="center" shrink={false}>
              <Spinner label="正在載入 Issue" labelHidden />
            </Box>
          ) : (
            <IconButton
              icon="refresh"
              label="重新整理 Issue"
              tooltip="重新整理 Issue"
              size="xs"
              onPress={() => void load(true)}
            />
          )}
        </Row>
      </Row>

      <ProgressSummary issues={todoIssues} />

      <BrowserProblem />
      <WorkspaceProblem />
      <CreatedPromptCard />
      <NeedsInputBanner />

      <Tabs label="Issue 狀態" value={currentFilter} onChange={changeFilter}>
        <Tab value="open" label="開啟中" />
        <Tab value="closed" label="已關閉" />
        <Tab value="all" label="全部" />
      </Tabs>

      <Input
        label="搜尋 Issue"
        labelHidden
        type="search"
        placeholder={`搜尋${FILTER_LABEL[currentFilter] ?? ''} Issue`}
        value={currentSearch}
        onChange={changeSearch}
        onSubmit={applySearch}
      />

      <Row gap="xs" align="center">
        <Box grow>
          <Select
            label="排序"
            labelHidden
            value={currentSort}
            disabled={busy}
            options={[
              { value: 'newest', label: '最新' },
              { value: 'oldest', label: '最舊' },
              { value: 'updated', label: '最近更新' },
              { value: 'comments', label: '留言最多' }
            ]}
            onChange={changeSort}
          />
        </Box>
        <Button
          variant={currentFiltersOpen ? 'solid' : 'outline'}
          size="xs"
          disabled={!current}
          onPress={() => {
            const next = !currentFiltersOpen
            set(filtersOpen, next)
            if (next && current) void loadRepoMeta(current.repo)
          }}
        >
          篩選{activeFilterCount ? ` (${activeFilterCount})` : ''}
        </Button>
      </Row>

      {currentFiltersOpen && (
        <Box border radius="md" padding="sm" background="card">
          <Stack gap="sm">
            <Select
              label="工作區"
              value={currentWorkspaceFilter || 'all'}
              options={[
                { value: 'all', label: '任何工作區' },
                { value: 'has', label: '已有工作區' },
                { value: 'working', label: '進行中' },
                { value: 'needs-input', label: '需要輸入' },
                { value: 'merged', label: '已合併' }
              ]}
              onChange={(value) => set(workspaceFilter, value === 'all' ? '' : value)}
            />
            <Checkbox
              label="指派給我"
              checked={currentAssignedToMe}
              onChange={(checked) => {
                set(assignedToMe, checked)
                if (checked) set(assigneeFilter, '')
                applyQuery()
              }}
            />
            <Checkbox
              label="我建立的"
              checked={currentCreatedByMe}
              onChange={(checked) => {
                set(createdByMe, checked)
                applyQuery()
              }}
            />
            {currentMetaLoading ? (
              <Spinner label="正在載入篩選條件" />
            ) : currentMetaProblem ? (
              <Stack gap="sm">
                <Callout tone="warning" title="無法載入篩選條件">
                  <Text size="xs">{currentMetaProblem.message}</Text>
                </Callout>
                <Button
                  variant="outline"
                  size="xs"
                  onPress={() => {
                    if (current) void loadRepoMeta(current.repo, true)
                  }}
                >
                  重試
                </Button>
              </Stack>
            ) : currentMeta ? (
              <>
                <Select
                  label="標籤"
                  value={currentLabel || 'any'}
                  options={[
                    { value: 'any', label: '任何標籤' },
                    ...currentMeta.labels.map((label) => ({
                      value: label.name,
                      label: label.name
                    }))
                  ]}
                  onChange={(value) => {
                    set(labelFilter, value === 'any' ? '' : value)
                    applyQuery()
                  }}
                />
                <Select
                  label="指派對象"
                  value={currentAssignee || 'any'}
                  options={[
                    { value: 'any', label: '任何人' },
                    ...currentMeta.assignees.map((assignee) => ({
                      value: assignee,
                      label: `@${assignee}`
                    }))
                  ]}
                  onChange={(value) => {
                    const next = value === 'any' ? '' : value
                    set(assigneeFilter, next)
                    if (next) set(assignedToMe, false)
                    applyQuery()
                  }}
                />
                <Select
                  label="里程碑"
                  value={currentMilestone || 'any'}
                  options={[
                    { value: 'any', label: '任何里程碑' },
                    ...currentMeta.milestones.map((milestone) => ({
                      value: milestone.title,
                      label: milestone.title
                    }))
                  ]}
                  onChange={(value) => {
                    set(milestoneFilter, value === 'any' ? '' : value)
                    applyQuery()
                  }}
                />
              </>
            ) : null}
            <Button variant="ghost" size="xs" onPress={clearFilters}>
              清除篩選
            </Button>
          </Stack>
        </Box>
      )}

      <Row gap="xs" align="center">
        <Box grow>
          <Tabs
            label="檢視方式"
            value={currentView}
            onChange={(value) => set(viewMode, value === 'board' ? 'board' : 'list')}
          >
            <Tab value="list" label="清單" />
            <Tab value="board" label="看板" />
          </Tabs>
        </Box>
        {creatingTodo && (
          <Box width={24} height={24} align="center" justify="center" shrink={false}>
            <Spinner label="正在建立待辦" labelHidden />
          </Box>
        )}
      </Row>

      <Input
        label="新增待辦"
        labelHidden
        placeholder="＋ 新增待辦（按 Enter 在 GitHub 建立 Issue）"
        value={currentTodoDraft}
        disabled={!current || creatingTodo}
        maxLength={256}
        onChange={(value) => set(newTodoDraft, value)}
        onSubmit={() => void createItem('todo')}
      />

      <TodoProblems />

      {currentProblem && current && (
        <Callout tone="warning" title="目前顯示的是快取的 Issue">
          <Text size="xs">{currentProblem.message}</Text>
        </Callout>
      )}

      {currentProblem && !current && (
        <EmptyState icon="warning" title="無法載入 Issue" description={currentProblem.message}>
          <Stack gap="sm">
            {currentProblem.next && (
              <Text muted size="xs">
                {currentProblem.next}
              </Text>
            )}
            <Button variant="outline" size="xs" disabled={busy} onPress={() => void load(true)}>
              再試一次
            </Button>
          </Stack>
        </EmptyState>
      )}

      {!currentProblem && busy && !current && <Spinner label="正在載入 Issue" />}

      {!currentProblem && current && current.issues.length === 0 && !busy && (
        <EmptyState
          icon={hasAnyFilter ? 'search' : 'check'}
          title={hasAnyFilter ? '沒有符合的 Issue' : currentFilter === 'open' ? '沒有開啟中的 Issue' : '沒有 Issue'}
          description={
            hasAnyFilter
              ? '請試著更改搜尋或篩選條件。'
              : currentFilter === 'open'
                ? '這個 GitHub 儲存庫沒有開啟中的 Issue。'
                : '沒有符合這個篩選條件的項目。'
          }
        >
          <Button
            variant="outline"
            size="xs"
            disabled={busy}
            onPress={hasAnyFilter ? clearAllQuery : () => void load(true)}
          >
            {hasAnyFilter ? '清除搜尋與篩選' : '重新整理'}
          </Button>
        </EmptyState>
      )}

      {!currentProblem &&
        current &&
        current.issues.length > 0 &&
        visibleIssues.length === 0 &&
        !busy && (
          <EmptyState
            icon="filter"
            title="沒有符合此工作區篩選的 Issue"
            description="請換一個工作區篩選條件，或清除篩選。"
          >
            <Button
              variant="outline"
              size="xs"
              disabled={busy}
              onPress={() => set(workspaceFilter, '')}
            >
              清除工作區篩選
            </Button>
          </EmptyState>
        )}

      {current && todoIssues.length > 0 && currentView === 'board' && (
        <BoardView issues={todoIssues} />
      )}

      {current && todoIssues.length > 0 && currentView === 'list' && (
        <Stack gap="md">
          {LIST_GROUP_ORDER.filter((status) => todoGroups[status].length > 0).map((status) => (
            <Stack key={status} gap="xs">
              <StatusGroupHeader status={status} count={todoGroups[status].length} />
              <Stack gap="none">
                {todoGroups[status].map((issue, index) => (
                  <IssueRow
                    key={issue.number}
                    issue={issue}
                    last={index === todoGroups[status].length - 1}
                    workspaces={linkedByIssue.get(issue.number) ?? []}
                  />
                ))}
              </Stack>
            </Stack>
          ))}
        </Stack>
      )}

      {current && visibleIssues.length > 0 && (
        <Row justify="between" align="center">
          <Text muted size="xs">
            更新於 <RelativeTime at={current.fetchedAt} />
          </Text>
          {hasMore && currentLimit < MAX_VISIBLE ? (
            <Button variant="ghost" size="xs" disabled={busy} onPress={loadMore}>
              載入更多
            </Button>
          ) : (
            <Text muted size="xs">
              {hasMore ? `僅顯示前 ${MAX_VISIBLE} 筆` : '已到清單底部'}
            </Text>
          )}
        </Row>
      )}

      {current && <NotesSection notes={noteIssues} canCreate={Boolean(current)} />}
    </Stack>
  )
}

type TimelineEntry =
  | { kind: 'comment'; at: number; comment: IssueComment }
  | { kind: 'event'; at: number; event: IssueEvent }

function buildTimeline(detail: IssueDetailSnapshot): TimelineEntry[] {
  const entries: TimelineEntry[] = [
    ...detail.events.map((event) => ({ kind: 'event' as const, at: event.createdAt, event })),
    ...detail.comments.map((comment) => ({ kind: 'comment' as const, at: comment.createdAt, comment }))
  ]
  return entries.sort(
    (a, b) =>
      a.at - b.at ||
      (a.kind === 'event' ? 0 : 1) - (b.kind === 'event' ? 0 : 1)
  )
}

function eventGlyph(event: IssueEvent): string {
  switch (event.event) {
    case 'closed':
      return '✓'
    case 'reopened':
      return '↻'
    case 'milestoned':
    case 'demilestoned':
      return '◆'
    case 'labeled':
    case 'unlabeled':
      return '●'
    case 'assigned':
    case 'unassigned':
      return '○'
    case 'referenced':
    case 'cross-referenced':
      return '↗'
    case 'renamed':
      return '✎'
    case 'locked':
    case 'unlocked':
      return '▣'
    default:
      return '•'
  }
}

function eventTone(event: IssueEvent): 'neutral' | 'accent' | 'success' | 'warning' | 'danger' {
  if (event.event === 'reopened') return 'success'
  if (event.event === 'closed' || event.event === 'locked') return 'neutral'
  if (event.event === 'milestoned' || event.event === 'demilestoned') return 'warning'
  return 'accent'
}

function stateReasonLabel(reason: string): string {
  const value = reason.replace(/_/g, ' ')
  if (value === 'completed') return '已完成'
  if (value === 'not planned') return '不予處理'
  if (value === 'duplicate') return '重複'
  return value
}

function eventAction(event: IssueEvent) {
  switch (event.event) {
    case 'labeled':
      return (
        <>
          <Text size="xs">新增了標籤</Text>
          {event.label && <Badge tone={event.label.tone}>{event.label.name}</Badge>}
        </>
      )
    case 'unlabeled':
      return (
        <>
          <Text size="xs">移除了標籤</Text>
          {event.label && <Badge tone={event.label.tone}>{event.label.name}</Badge>}
        </>
      )
    case 'assigned':
      return (
        <Text size="xs">
          {event.actor && event.assignee === event.actor
            ? '指派給自己'
            : `指派了 ${event.assignee ? `@${event.assignee}` : ''}`}
        </Text>
      )
    case 'unassigned':
      return (
        <Text size="xs">
          {event.actor && event.assignee === event.actor
            ? '取消了自己的指派'
            : `取消指派 ${event.assignee ? `@${event.assignee}` : ''}`}
        </Text>
      )
    case 'milestoned':
      return (
        <Text size="xs">
          將此 Issue 加入里程碑{' '}
          <Text size="xs" weight="medium">{event.milestone ?? '未知'}</Text>
        </Text>
      )
    case 'demilestoned':
      return (
        <Text size="xs">
          將此 Issue 從里程碑{' '}
          <Text size="xs" weight="medium">{event.milestone ?? '未知'}</Text> 移除
        </Text>
      )
    case 'closed':
      return (
        <Text size="xs">
          關閉了此 Issue
          {event.stateReason ? `（${stateReasonLabel(event.stateReason)}）` : ''}
        </Text>
      )
    case 'reopened':
      return <Text size="xs">重新開啟了此 Issue</Text>
    case 'referenced':
    case 'cross-referenced':
      return event.referenceUrl ? (
        <Link onPress={() => openIssue(event.referenceUrl!)}>引用了此 Issue</Link>
      ) : (
        <Text size="xs">引用了此 Issue</Text>
      )
    case 'renamed':
      return <Text size="xs">重新命名了此 Issue</Text>
    case 'locked':
      return <Text size="xs">鎖定了此 Issue</Text>
    case 'unlocked':
      return <Text size="xs">解除鎖定了此 Issue</Text>
    default:
      return <Text size="xs">{event.event.replace(/_/g, ' ')}</Text>
  }
}

function EventRow({ event }: { event: IssueEvent }) {
  return (
    <Row gap="sm" align="start">
      <Box
        width={22}
        height={22}
        radius="full"
        background="muted"
        align="center"
        justify="center"
        shrink={false}
      >
        <Text size="xs" tone={eventTone(event)}>
          {eventGlyph(event)}
        </Text>
      </Box>
      <Stack gap="xs">
        <Row gap="xs" align="center" wrap>
          <Text size="xs" weight="medium">
            {event.actor ?? '某人'}
          </Text>
          {eventAction(event)}
          <Text muted size="xs">
            · <RelativeTime at={event.createdAt} />
          </Text>
        </Row>
      </Stack>
    </Row>
  )
}

function BrowserProblem() {
  const current = read(browserProblem)
  if (!current) return null
  return (
    <Callout tone="warning" title="無法開啟 Orca 瀏覽器">
      <Stack gap="xs">
        <Text size="xs">{current.message}</Text>
        {current.next && (
          <Text muted size="xs">
            {current.next}
          </Text>
        )}
      </Stack>
    </Callout>
  )
}

function WorkspaceProblem() {
  const current = read(workspaceProblem)
  if (!current) return null
  return (
    <Callout tone="warning" title="無法開啟工作區">
      <Stack gap="xs">
        <Text size="xs">{current.message}</Text>
        {current.next && (
          <Text muted size="xs">
            {current.next}
          </Text>
        )}
      </Stack>
    </Callout>
  )
}

function LinkedWorkspaceCard({ workspaces }: { workspaces: LinkedWorkspace[] }) {
  if (workspaces.length === 0) return null
  return (
    <Box border radius="md" padding="sm" background="card">
      <Stack gap="sm">
        <Row justify="between" align="center">
          <Text size="xs" weight="semibold">
            Orca 工作區
          </Text>
          {workspaces.length > 1 && (
            <Text muted size="xs">
              {workspaces.length}
            </Text>
          )}
        </Row>
        {workspaces.map((workspace, index) => {
          const current = isCurrentWorkspace(workspace)
          const status = workspaceStatus(workspace)
          return (
            <Stack key={workspace.path} gap="xs">
              <Row justify="between" align="start" gap="sm">
                <Box grow>
                  <Stack gap="xs">
                    <Text size="xs" weight="medium">
                      {workspace.name}
                    </Text>
                    {workspace.branch && workspace.branch !== workspace.name && (
                      <Text muted size="xs">
                        {workspace.branch}
                      </Text>
                    )}
                    <Row gap="xs" align="center" wrap>
                      {status.icon === 'branch' ? (
                        <Badge tone={status.tone}>{status.label}</Badge>
                      ) : (
                        <Button
                          variant="ghost"
                          size="xs"
                          icon={status.icon}
                          tone={status.tone}
                          tooltip={status.tooltip}
                          onPress={() =>
                            status.merged && workspace.pullRequest
                              ? openIssue(workspace.pullRequest.url)
                              : openWorkspace(workspace)
                          }
                        >
                          {status.label}
                        </Button>
                      )}
                      {typeof workspace.lastActivityAt === 'number' && (
                        <Text muted size="xs">
                          · <RelativeTime at={workspace.lastActivityAt} />
                        </Text>
                      )}
                      {typeof workspace.changedFiles === 'number' && (
                        <Text muted size="xs">
                          ·{' '}
                          {workspace.changedFiles === 0
                            ? '沒有變更'
                            : `${workspace.changedFiles} 項變更`}
                        </Text>
                      )}
                    </Row>
                  </Stack>
                </Box>
                <Row gap="xs" align="center">
                  {current ? (
                    <Badge tone="neutral">目前</Badge>
                  ) : (
                    <Button
                      variant="outline"
                      size="xs"
                      onPress={() => openWorkspace(workspace)}
                    >
                      開啟
                    </Button>
                  )}
                </Row>
              </Row>
              {index < workspaces.length - 1 && <Separator />}
            </Stack>
          )
        })}
      </Stack>
    </Box>
  )
}

function NeedsInputBanner() {
  const workspaces = read(linkedWorkspaces) ?? []
  if (read(workspaceFilter) === 'needs-input') return null
  const waiting = workspaces.filter(
    (workspace) => workspace.merged !== true && workspace.state === 'needs-input'
  )
  if (waiting.length === 0) return null
  const first = primaryWorkspace(waiting)
  if (!first) return null
  return (
    <Callout
      tone="warning"
      title={
        waiting.length === 1
          ? '1 個 agent 需要你的輸入'
          : `${waiting.length} 個 agent 需要你的輸入`
      }
    >
      <Row justify="between" align="center" gap="sm">
        <Text size="xs">
          {first.name} 正在等你
          {waiting.length > 1 ? ` · 另有 ${waiting.length - 1} 個` : ''}。
        </Text>
        {isCurrentWorkspace(first) ? (
          <Badge tone="neutral">目前</Badge>
        ) : (
          <Button variant="outline" size="xs" onPress={() => openWorkspace(first)}>
            開啟
          </Button>
        )}
      </Row>
    </Callout>
  )
}

function pullRequestStateLabel(state: LinkedPullRequest['state']): string {
  return state === 'merged' ? '已合併' : state === 'closed' ? '已關閉' : '開啟中'
}

function pullRequestStateTone(
  state: LinkedPullRequest['state']
): 'success' | 'accent' | 'neutral' {
  return state === 'merged' ? 'accent' : state === 'closed' ? 'neutral' : 'success'
}

function EditIssueForm({
  title,
  body,
  preview,
  busy,
  problem,
  onTitle,
  onBody,
  onPreview,
  onCancel,
  onSave
}: {
  title: string
  body: string
  preview: boolean
  busy: boolean
  problem: IssuesProblem | null
  onTitle: (value: string) => void
  onBody: (value: string) => void
  onPreview: (value: boolean) => void
  onCancel: () => void
  onSave: () => void
}) {
  return (
    <Box border radius="md" padding="sm" background="card">
      <Stack gap="sm">
        <Row justify="between" align="center">
          <Text weight="semibold" size="xs">
            編輯 Issue
          </Text>
          {busy && <Spinner label="正在儲存 Issue" labelHidden />}
        </Row>
        <Input
          label="標題"
          value={title}
          maxLength={256}
          disabled={busy}
          onChange={onTitle}
        />
        <Tabs
          label="Issue 內文模式"
          value={preview ? 'preview' : 'write'}
          onChange={(value) => onPreview(value === 'preview')}
        >
          <Tab value="write" label="編寫" />
          <Tab value="preview" label="預覽" />
        </Tabs>
        {preview ? (
          <Box border radius="md" padding="sm" background="card">
            {body.trim() ? (
              <Markdown content={body} />
            ) : (
              <Text muted size="xs">
                沒有說明。
              </Text>
            )}
          </Box>
        ) : (
          <Textarea
            label="說明"
            rows={10}
            value={body}
            disabled={busy}
            onChange={onBody}
          />
        )}
        {problem && (
          <Callout tone="danger" title="無法儲存 Issue">
            <Stack gap="xs">
              <Text size="xs">{problem.message}</Text>
              {problem.next && (
                <Text muted size="xs">
                  {problem.next}
                </Text>
              )}
            </Stack>
          </Callout>
        )}
        <Row justify="end">
          <Button variant="ghost" size="xs" disabled={busy} onPress={onCancel}>
            取消
          </Button>
          <Button size="xs" disabled={busy || !title.trim()} onPress={onSave}>
            儲存
          </Button>
        </Row>
      </Stack>
    </Box>
  )
}

function LinkedPullRequestsCard({
  pullRequests
}: {
  pullRequests: LinkedPullRequest[]
}) {
  if (pullRequests.length === 0) return null
  return (
    <Box border radius="md" padding="sm" background="card">
      <Stack gap="sm">
        <Text size="xs" weight="semibold">
          PR
        </Text>
        {pullRequests.map((pullRequest) => (
          <Row key={pullRequest.url} justify="between" align="start" gap="sm">
            <Box grow>
              <Row gap="xs" align="center" wrap>
                <Badge tone={pullRequestStateTone(pullRequest.state)}>
                  {pullRequestStateLabel(pullRequest.state)}
                </Badge>
                <Text size="xs" weight="medium">
                  #{pullRequest.number} {pullRequest.title}
                </Text>
              </Row>
            </Box>
            <Box shrink={false}>
              <IconButton
                icon="open-external"
                label={`在 GitHub 開啟 PR #${pullRequest.number}`}
                tooltip="在 GitHub 開啟"
                size="xs"
                variant="ghost"
                onPress={() => openIssue(pullRequest.url)}
              />
            </Box>
          </Row>
        ))}
      </Stack>
    </Box>
  )
}

function CreatedPromptCard() {
  const current = read(createdPrompt)
  const problem = read(workspaceProblem)
  const activeWorkspaceId = read(activeWorkspace)
  if (!current) return null
  if (current.workspaceId && current.workspaceId !== activeWorkspaceId && !problem) {
    return null
  }
  return (
    <Box border radius="md" padding="sm" background="card">
      <Stack gap="sm">
        <Row justify="between" align="center" gap="sm">
          <Stack gap="xs">
            <Text size="xs" weight="semibold">
              {`Agent 提示詞 · #${current.issueNumber}`}
            </Text>
            <Text muted size="xs">
              {current.name} 已連同終端機開啟。請把這段提示詞複製到那裡的 agent；
              不會自動送出。
            </Text>
          </Stack>
          <Button variant="ghost" size="xs" onPress={() => set(createdPrompt, null)}>
            關閉
          </Button>
        </Row>
        {current.agentProblem && (
          <Callout tone="warning" title="已建立 worktree，但 agent 沒有啟動">
            <Stack gap="xs">
              <Text size="xs">{current.agentProblem.message}</Text>
              {current.agentProblem.next && (
                <Text muted size="xs">
                  {current.agentProblem.next}
                </Text>
              )}
            </Stack>
          </Callout>
        )}
        <Textarea
          label="Agent 提示詞"
          rows={8}
          value={current.prompt}
          onChange={(value) => set(createdPrompt, { ...current, prompt: value })}
        />
        {problem && (
          <Row justify="end">
            <Button
              variant="outline"
              size="xs"
              disabled={!current.path}
              onPress={() => openWorkspacePath(current.path)}
            >
              重試開啟工作區
            </Button>
          </Row>
        )}
      </Stack>
    </Box>
  )
}

function CommentEditor({
  disabled,
  label,
  placeholder,
  rows,
  onSubmit
}: {
  disabled: boolean
  label: string
  placeholder: string
  rows: number
  onSubmit: () => void
}) {
  const body = read(commentBody)
  const preview = read(commentPreview)

  return (
    <Stack gap="sm">
      <Tabs
        label="留言模式"
        value={preview ? 'preview' : 'write'}
        onChange={(value) => set(commentPreview, value === 'preview')}
      >
        <Tab value="write" label="編寫" />
        <Tab value="preview" label="預覽" />
      </Tabs>
      {preview ? (
        <Box border radius="md" padding="sm" background="card">
          {body.trim() ? (
            <Markdown content={body} />
          ) : (
            <Text muted size="xs">
              還沒有可預覽的內容。
            </Text>
          )}
        </Box>
      ) : (
        <Textarea
          label={label}
          labelHidden
          rows={rows}
          placeholder={placeholder}
          value={body}
          disabled={disabled}
          onChange={(value) => set(commentBody, value)}
          onSubmit={onSubmit}
        />
      )}
      <Row justify="end">
        <Button size="xs" disabled={disabled || !body.trim()} onPress={onSubmit}>
          留言
        </Button>
      </Row>
    </Stack>
  )
}

function EditCommentEditor({
  disabled,
  onSave,
  onCancel
}: {
  disabled: boolean
  onSave: () => void
  onCancel: () => void
}) {
  const body = read(editingCommentBody)
  const preview = read(editingCommentPreview)
  return (
    <Stack gap="sm">
      <Text weight="semibold" size="xs">
        編輯留言
      </Text>
      <Tabs
        label="留言編輯模式"
        value={preview ? 'preview' : 'write'}
        onChange={(value) => set(editingCommentPreview, value === 'preview')}
      >
        <Tab value="write" label="編寫" />
        <Tab value="preview" label="預覽" />
      </Tabs>
      {preview ? (
        <Box border radius="md" padding="sm" background="card">
          {body.trim() ? (
            <Markdown content={body} />
          ) : (
            <Text muted size="xs">
              還沒有可預覽的內容。
            </Text>
          )}
        </Box>
      ) : (
        <Textarea
          label="編輯留言"
          rows={6}
          value={body}
          disabled={disabled}
          onChange={(value) => set(editingCommentBody, value)}
          onSubmit={onSave}
        />
      )}
      <Row justify="end">
        <Button variant="ghost" size="xs" disabled={disabled} onPress={onCancel}>
          取消
        </Button>
        <Button size="xs" disabled={disabled || !body.trim()} onPress={onSave}>
          儲存
        </Button>
      </Row>
    </Stack>
  )
}

function IssueDetailView({ issue: selectedIssue }: { issue: GitHubIssue }) {
  const current = read(snapshot)
  const currentDetail = read(detail)
  const currentProblem = read(detailProblem)
  const busy = read(detailLoading)
  const linkedPullRequests = currentDetail?.pullRequests ?? []
  const issue = currentDetail?.issue ?? selectedIssue
  const currentLinkedWorkspaces = read(linkedWorkspaces)
  const issueWorkspaces = (currentLinkedWorkspaces ?? []).filter(
    (workspace) => workspace.issueNumber === issue.number
  )
  const milestone = currentDetail?.issue.milestone ?? null
  const detailChecklist = currentDetail
    ? countChecklist(currentDetail.issue.body)
    : (issue.checklist ?? null)
  const visibleLabels = issue.labels.slice(0, 8)
  const hiddenLabels = issue.labels.length - visibleLabels.length
  const repo = current?.repo
  const viewer = currentDetail?.viewer ?? null
  const isAssignedToMe = viewer !== null && issue.assignees.includes(viewer)
  const updating = read(actionBusy)
  const commentsBusy = read(commentsLoading)
  const currentCommentsProblem = read(commentsProblem)
  const currentActionProblem = read(actionProblem)
  const currentReply = read(replyingTo)
  const currentEditingComment = read(editingComment)
  const currentDeletingComment = read(deletingComment)
  const currentPending = read(pendingState)
  const currentTriageOpen = read(triageOpen)
  const currentLabelsOpen = read(labelsOpen)
  const currentMilestoneOpen = read(milestoneOpen)
  const currentMeta = read(repoMeta)
  const currentMetaLoading = read(metaLoading)
  const currentMetaProblem = read(metaProblem)
  const currentStartOpen = read(startOpen)
  const currentStartName = read(startName)
  const currentStartBase = read(startBase)
  const currentStartAgent = read(startAgent)
  const currentStartBusy = read(startBusy)
  const currentStartProblem = read(startProblem)
  const currentStartResult = read(startResult)
  const currentStartPromptOpen = read(startPromptOpen)
  const currentStartPromptText = read(startPromptText)
  const currentPromptClosing = read(promptClosing)
  const currentStartPromptPreview = read(startPromptPreview)
  const currentEditOpen = read(editOpen)
  const currentEditTitle = read(editTitle)
  const currentEditBody = read(editBody)
  const currentEditPreview = read(editPreview)
  const promptPreview =
    repo && currentDetail
      ? issuePrompt(
          repo,
          {
            number: currentDetail.issue.number,
            title: currentDetail.issue.title,
            body: currentDetail.issue.body,
            url: currentDetail.issue.url,
            labels: currentDetail.issue.labels.map((label) => label.name),
            milestone: currentDetail.issue.milestone?.title ?? null
          },
          currentStartPromptText,
          currentPromptClosing
        )
      : ''
  const currentAgents = read(installedAgents)
  const currentAgentsLoading = read(agentsLoading)
  const currentAgentsProblem = read(agentsProblem)
  const currentBaseBranches = read(baseBranches)
  const currentBaseBranch = read(baseCurrentBranch)
  const currentBranchesLoading = read(branchesLoading)
  const currentBranchesProblem = read(branchesProblem)
  const controlsDisabled = busy || updating
  const currentOnlyComments = read(onlyComments)
  const startAgentOptions = (currentAgents ?? []).map((agent) => ({
    value: agent.id,
    label: agent.name
  }))
  const baseBranchOptions = [
    { value: '__default__', label: '儲存庫預設' },
    ...(currentBaseBranches ?? []).map((branch) => ({
      value: branch,
      label: branch === currentBaseBranch ? `${branch}（目前）` : branch
    }))
  ]
  const startAgentValue = startAgentOptions.some(
    (option) => option.value === currentStartAgent
  )
    ? currentStartAgent
    : ''
  const canStart =
    !currentStartBusy &&
    currentStartName.trim().length > 0 &&
    startAgentValue !== '' &&
    currentStartResult === null
  const timeline = currentDetail ? buildTimeline(currentDetail) : []
  const visibleTimeline = currentOnlyComments
    ? timeline.filter((entry) => entry.kind === 'comment')
    : timeline
  const lastCommentId = [...visibleTimeline]
    .reverse()
    .find((entry) => entry.kind === 'comment')?.comment.id

  function refreshDetail(): void {
    if (current) void loadDetail(issue, current.repo, true)
  }

  function submitComment(): void {
    if (!currentDetail || !repo) return
    const body = read(commentBody).trim()
    if (!body) return
    const number = currentDetail.issue.number
    void runIssueAction(
      number,
      () => plugin.request('issues.comment', { repo, number, body }),
      () => {
        set(commentBody, '')
        set(commentPreview, false)
        set(replyingTo, null)
        void loadDetail(currentDetail.issue, repo, true)
      }
    )
  }

  function quoteComment(comment: IssueComment): void {
    const quoted = comment.body
      .replace(/\s+$/, '')
      .split(/\r?\n/)
      .map((line) => `> ${line}`)
      .join('\n')
    const header = `> @${comment.author ?? '未知'} 留言：`
    set(commentBody, `${header}\n>\n${quoted || '> '}\n\n`)
    set(commentPreview, false)
    set(replyingTo, comment)
  }

  function clearReply(): void {
    set(replyingTo, null)
    set(commentBody, '')
    set(commentPreview, false)
  }

  function startEditingComment(comment: IssueComment): void {
    set(editingComment, comment)
    set(editingCommentBody, comment.body)
    set(editingCommentPreview, false)
    set(deletingComment, null)
    set(actionProblem, null)
    if (read(replyingTo)) {
      set(replyingTo, null)
      set(commentBody, '')
      set(commentPreview, false)
    }
  }

  function cancelEditingComment(): void {
    set(editingComment, null)
    set(editingCommentBody, '')
    set(editingCommentPreview, false)
    set(actionProblem, null)
  }

  function saveCommentEdit(): void {
    if (!currentDetail || !repo || !currentEditingComment || controlsDisabled) return
    const body = read(editingCommentBody).trim()
    if (!body) {
      set(actionProblem, {
        code: 'invalid_action',
        message: '請先寫下留言。',
        next: '留言不能是空的。'
      })
      return
    }
    const number = currentDetail.issue.number
    const target = currentEditingComment
    void runIssueAction(
      number,
      () =>
        plugin.request('issues.editComment', {
          repo,
          number,
          commentId: target.id,
          body
        }),
      () => {
        updateDetailSnapshot((detailValue) => ({
          ...detailValue,
          comments: detailValue.comments.map((comment) =>
            comment.id === target.id ? { ...comment, body } : comment
          )
        }))
        set(editingComment, null)
        set(editingCommentBody, '')
        set(editingCommentPreview, false)
      }
    )
  }

  function requestDeleteComment(comment: IssueComment): void {
    set(deletingComment, comment)
    set(actionProblem, null)
    if (read(editingComment)?.id === comment.id) cancelEditingComment()
    if (read(replyingTo)?.id === comment.id) clearReply()
  }

  function cancelDeleteComment(): void {
    set(deletingComment, null)
    set(actionProblem, null)
  }

  function deleteCommentNow(): void {
    if (!currentDetail || !repo || !currentDeletingComment || controlsDisabled) return
    const number = currentDetail.issue.number
    const target = currentDeletingComment
    void runIssueAction(
      number,
      () =>
        plugin.request('issues.deleteComment', {
          repo,
          number,
          commentId: target.id
        }),
      () => {
        updateDetailSnapshot((detailValue) => ({
          ...detailValue,
          issue: {
            ...detailValue.issue,
            comments: Math.max(0, detailValue.issue.comments - 1)
          },
          comments: detailValue.comments.filter((comment) => comment.id !== target.id)
        }))
        set(deletingComment, null)
        if (read(replyingTo)?.id === target.id) clearReply()
      }
    )
  }

  function renderComment(comment: IssueComment, showDivider: boolean) {
    const canModify = viewer !== null && comment.author === viewer
    const canEdit = canModify && comment.truncated !== true
    const commentActionsDisabled =
      controlsDisabled || currentEditingComment?.id === comment.id
    return (
      <Stack key={comment.id} gap="xs">
        <Box border radius="md" padding="sm" background="card">
          <Stack gap="sm">
            <Row justify="between" align="center" gap="sm">
              <Row gap="xs" align="center">
                <Avatar name={comment.author} />
                <Text size="xs" weight="medium">
                  {comment.author ?? '未知'}
                </Text>
                <Text muted size="xs">
                  <RelativeTime at={comment.createdAt} />
                </Text>
              </Row>
              <Row gap="xs" align="center">
                {canModify && (
                  <>
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={
                        controlsDisabled ||
                        currentEditingComment?.id === comment.id ||
                        !canEdit
                      }
                      tooltip={
                        comment.truncated
                          ? '超過 8,000 字元的留言只能在 GitHub 上編輯。'
                          : undefined
                      }
                      onPress={() => startEditingComment(comment)}
                    >
                      編輯
                    </Button>
                    <Button
                      variant="ghost"
                      tone="danger"
                      size="xs"
                      disabled={commentActionsDisabled}
                      onPress={() => requestDeleteComment(comment)}
                    >
                      刪除
                    </Button>
                  </>
                )}
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={controlsDisabled || currentEditingComment?.id === comment.id}
                  onPress={() => quoteComment(comment)}
                >
                  回覆
                </Button>
              </Row>
            </Row>
            <Separator />
            {currentEditingComment?.id === comment.id ? (
              <EditCommentEditor
                disabled={controlsDisabled}
                onSave={saveCommentEdit}
                onCancel={cancelEditingComment}
              />
            ) : (
              <>
                <Markdown content={comment.body || '_沒有內容。_'} />
                {currentDeletingComment?.id === comment.id && (
                  <Callout tone="danger" title="要刪除這則留言嗎？">
                    <Stack gap="sm">
                      <Text size="xs">此動作無法復原。</Text>
                      <Row justify="end">
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={controlsDisabled}
                          onPress={cancelDeleteComment}
                        >
                          取消
                        </Button>
                        <Button
                          variant="solid"
                          tone="danger"
                          size="xs"
                          disabled={controlsDisabled}
                          onPress={deleteCommentNow}
                        >
                          刪除留言
                        </Button>
                      </Row>
                    </Stack>
                  </Callout>
                )}
              </>
            )}
            {currentReply?.id === comment.id && (
              <>
                <Separator />
                <Row justify="between" align="center">
                  <Text muted size="xs">
                    回覆 {comment.author ?? '未知'}
                  </Text>
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={controlsDisabled}
                    onPress={clearReply}
                  >
                    取消
                  </Button>
                </Row>
                <CommentEditor
                  disabled={controlsDisabled}
                  label="回覆"
                  placeholder="寫下回覆"
                  rows={6}
                  onSubmit={submitComment}
                />
              </>
            )}
          </Stack>
        </Box>
        {showDivider && <Separator />}
      </Stack>
    )
  }

  function changeState(state: 'open' | 'closed', reason?: 'completed' | 'not planned'): void {
    if (!currentDetail || !repo) return
    const number = currentDetail.issue.number
    const input =
      reason === undefined
        ? { repo, number, state }
        : { repo, number, state, reason }
    void runIssueAction(
      number,
      () => plugin.request('issues.setState', input),
      () => {
        updateDetailSnapshot((currentDetailValue) => ({
          ...currentDetailValue,
          issue: {
            ...currentDetailValue.issue,
            state,
            stateReason: reason ?? null
          }
        }))
        set(pendingState, null)
        void load(true)
      }
    )
  }

  function toggleAssign(): void {
    if (!currentDetail || !repo) return
    const assign = !viewer || !currentDetail.issue.assignees.includes(viewer)
    const number = currentDetail.issue.number
    void runIssueAction(
      number,
      () => plugin.request('issues.assignMe', { repo, number, assign }),
      () => {
        if (!viewer) {
          void loadDetail(currentDetail.issue, repo, true)
          return
        }
        updateDetailSnapshot((currentDetailValue) => ({
          ...currentDetailValue,
          issue: {
            ...currentDetailValue.issue,
            assignees: assign
              ? [...currentDetailValue.issue.assignees, viewer]
              : currentDetailValue.issue.assignees.filter((assignee) => assignee !== viewer)
          }
        }))
      }
    )
  }

  function toggleLabel(name: string, add: boolean): void {
    if (!currentDetail || !repo) return
    const label = currentMeta?.labels.find((entry) => entry.name === name)
    const number = currentDetail.issue.number
    void runIssueAction(
      number,
      () => plugin.request('issues.setLabel', { repo, number, name, add }),
      () => {
        updateDetailSnapshot((currentDetailValue) => {
          const exists = currentDetailValue.issue.labels.some((entry) => entry.name === name)
          const labels = add
            ? exists
              ? currentDetailValue.issue.labels
              : [...currentDetailValue.issue.labels, { name, tone: label?.tone ?? 'neutral' }]
            : currentDetailValue.issue.labels.filter((entry) => entry.name !== name)
          return { ...currentDetailValue, issue: { ...currentDetailValue.issue, labels } }
        })
      }
    )
  }

  function changeMilestone(value: string): void {
    if (!currentDetail || !repo) return
    const milestone =
      value !== 'none'
        ? currentMeta?.milestones.find((entry) => String(entry.number) === value) ?? null
        : null
    const issueNumber = currentDetail.issue.number
    void runIssueAction(
      issueNumber,
      () =>
        plugin.request('issues.setMilestone', {
          repo,
          number: issueNumber,
          milestone: milestone?.number ?? null
        }),
      () => {
        updateDetailSnapshot((currentDetailValue) => ({
          ...currentDetailValue,
          issue: {
            ...currentDetailValue.issue,
            milestone: milestone
              ? { number: milestone.number, title: milestone.title }
              : null
          }
        }))
      }
    )
  }

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Link onPress={clearDetail}>← 返回</Link>
        <Row gap="xs" align="center">
          {!currentStartOpen && (
            <Button
              variant="solid"
              size="xs"
              disabled={!currentDetail || currentStartBusy}
              onPress={openStartWork}
            >
              啟動 Agent
            </Button>
          )}
          {!currentEditOpen && (
            <IconButton
              icon="edit"
              label="編輯 Issue 標題與內文"
              tooltip="編輯 Issue"
              variant="ghost"
              size="xs"
              disabled={!currentDetail || updating}
              onPress={openEditIssue}
            />
          )}
          {busy ? (
            <Box width={24} height={24} align="center" justify="center" shrink={false}>
              <Spinner label="正在載入 Issue" labelHidden />
            </Box>
          ) : (
            <IconButton
              icon="refresh"
              label="重新整理 Issue"
              tooltip="重新整理 Issue"
              size="xs"
              onPress={refreshDetail}
            />
          )}
        </Row>
      </Row>

      <BrowserProblem />
      <WorkspaceProblem />
      <CreatedPromptCard />
      <NeedsInputBanner />

      <Row justify="between" align="start" gap="sm">
        <Box grow>
          <Stack gap="xs">
            <Heading level={2}>{issue.title}</Heading>
            <Row gap="xs" align="center" wrap>
              <Badge tone={issue.state === 'closed' ? 'neutral' : 'success'}>
                {issue.state === 'closed' ? '已關閉' : '開啟中'}
              </Badge>
              <Text muted size="xs">
                #{issue.number}
              </Text>
              <Text muted size="xs">
                · {issue.author ?? '未知'} 開啟於 <RelativeTime at={issue.createdAt} />
              </Text>
              <IconButton
                icon="open-external"
                label="在 GitHub 開啟 Issue"
                tooltip="在 GitHub 開啟"
                variant="outline"
                size="xs"
                onPress={() => openIssue(issue.url)}
              />
            </Row>
            {visibleLabels.length > 0 && (
              <Row gap="xs" wrap>
                {visibleLabels.map((label) => (
                  <Badge key={label.name} tone={label.tone}>
                    {label.name}
                  </Badge>
                ))}
                {hiddenLabels > 0 && (
                  <Text muted size="xs">
                    +{hiddenLabels}
                  </Text>
                )}
              </Row>
            )}
            {detailChecklist && (
              <Text muted size="xs">
                {`檢查清單 ✓ ${detailChecklist.done}/${detailChecklist.total}`}
              </Text>
            )}
          </Stack>
        </Box>
        <Button
          variant="outline"
          size="xs"
          disabled={!currentDetail}
          tooltip={currentTriageOpen ? '收起分流操作' : '展開分流操作'}
          onPress={() => set(triageOpen, !currentTriageOpen)}
        >
          分流 {currentTriageOpen ? '▴' : '▾'}
        </Button>
      </Row>

      <TodoControls issue={issue} disabled={!currentDetail || updating} />
      <TodoProblems />

      {currentEditOpen && (
        <EditIssueForm
          title={currentEditTitle}
          body={currentEditBody}
          preview={currentEditPreview}
          busy={updating}
          problem={currentActionProblem}
          onTitle={(value) => set(editTitle, value)}
          onBody={(value) => set(editBody, value)}
          onPreview={(value) => set(editPreview, value)}
          onCancel={() => {
            set(editOpen, false)
            set(editPreview, false)
            set(actionProblem, null)
          }}
          onSave={saveIssueEdit}
        />
      )}

      <LinkedWorkspaceCard workspaces={issueWorkspaces} />

      {currentStartOpen && (
        <Box border radius="md" padding="sm" background="card">
          <Stack gap="sm">
            <Row justify="between" align="center">
              <Text weight="semibold" size="xs">
                啟動 Agent
              </Text>
              {currentStartBusy && <Spinner label="正在啟動 agent" labelHidden />}
            </Row>
            <Text muted size="xs">
              建立與 Issue #{issue.number} 連結的 Orca worktree，並用提示詞啟動所選的 agent。
              新工作區會自動開啟。
            </Text>
            <Input
              label="工作區名稱"
              value={currentStartName}
              disabled={currentStartBusy}
              onChange={(value) => set(startName, value)}
            />
            {currentBaseBranches !== null ? (
              <Select
                label="基底分支"
                value={currentStartBase === '' ? '__default__' : currentStartBase}
                disabled={currentStartBusy}
                options={baseBranchOptions}
                onChange={(value) => set(startBase, value === '__default__' ? '' : value)}
              />
            ) : (
              <Input
                label="基底分支"
                placeholder="儲存庫預設"
                value={currentStartBase}
                disabled={currentStartBusy}
                onChange={(value) => set(startBase, value)}
              />
            )}
            {currentBranchesLoading && <Spinner label="正在載入分支" />}
            {currentBranchesProblem && (
              <Text muted size="xs">
                {currentBranchesProblem.message}
                {currentBranchesProblem.next ? ` ${currentBranchesProblem.next}` : ''}
              </Text>
            )}
            {!currentBranchesLoading &&
              currentBaseBranches &&
              currentBaseBranches.length === 0 &&
              !currentBranchesProblem && (
                <Text muted size="xs">
                  找不到本機分支。這個儲存庫可能還沒有任何提交。
                </Text>
              )}
            {currentAgentsLoading && <Spinner label="正在載入 agent" />}
            {currentAgentsProblem && (
              <Callout tone="warning" title="無法載入已安裝的 agent">
                <Stack gap="sm">
                  <Text size="xs">{currentAgentsProblem.message}</Text>
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={currentStartBusy}
                    onPress={() => void loadAgents(true)}
                  >
                    重試
                  </Button>
                </Stack>
              </Callout>
            )}
            {!currentAgentsLoading &&
              !currentAgentsProblem &&
              currentAgents &&
              currentAgents.length === 0 && (
                <Callout tone="warning" title="沒有安裝任何 agent">
                  請先在 Orca 安裝 agent 再開始工作。
                </Callout>
              )}
            {currentAgents && currentAgents.length > 0 && (
              <Select
                label="Agent"
                placeholder="選擇 agent"
                value={startAgentValue}
                disabled={currentStartBusy}
                options={startAgentOptions}
                onChange={(value) => set(startAgent, value)}
              />
            )}
            {currentStartPromptOpen && (
              <Stack gap="xs">
                <Tabs
                  label="提示詞模式"
                  value={currentStartPromptPreview ? 'preview' : 'write'}
                  onChange={(value) => set(startPromptPreview, value === 'preview')}
                >
                  <Tab value="write" label="編寫" />
                  <Tab value="preview" label="預覽" />
                </Tabs>
                {currentStartPromptPreview ? (
                  <>
                    <CodeView code={promptPreview} label="提示詞預覽" wrap maxHeight="md" />
                    <Text muted size="xs">
                      這就是會原封不動送給 agent 的內容。
                    </Text>
                  </>
                ) : (
                  <>
                    <Textarea
                      label="提示詞"
                      rows={8}
                      value={currentStartPromptText}
                      onChange={(value) => set(startPromptText, value)}
                    />
                    <Text muted size="xs">
                      Issue 標題、儲存庫、網址、標籤與里程碑會自動加入，
                      這裡只需編輯任務內容。
                    </Text>
                  </>
                )}
              </Stack>
            )}
            {currentStartProblem && (
              <Callout tone="danger" title="無法啟動 agent">
                <Stack gap="xs">
                  <Text size="xs">{currentStartProblem.message}</Text>
                  {currentStartProblem.next && (
                    <Text muted size="xs">
                      {currentStartProblem.next}
                    </Text>
                  )}
                </Stack>
              </Callout>
            )}
            {currentStartResult && (
              <Callout tone="success" title="已建立工作區">
                <Text size="xs">
                  {[currentStartResult.path, currentStartResult.branch]
                    .filter(Boolean)
                    .join(' · ') || '已建立 worktree。'}
                </Text>
              </Callout>
            )}
            <Row justify="between" align="center" gap="sm">
              <Button
                variant="outline"
                size="xs"
                disabled={currentStartBusy}
                onPress={() => set(startPromptOpen, !currentStartPromptOpen)}
              >
                {currentStartPromptOpen ? '隱藏提示詞' : '顯示提示詞'}
              </Button>
              <Row gap="xs" align="center">
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={currentStartBusy}
                  onPress={() => set(startOpen, false)}
                >
                  {currentStartResult ? '關閉' : '取消'}
                </Button>
                <Button size="xs" disabled={!canStart} onPress={startIssue}>
                  開始啟動
                </Button>
              </Row>
            </Row>
          </Stack>
        </Box>
      )}

      {currentProblem && currentDetail && (
        <Callout tone="warning" title="目前顯示的是快取的詳細內容">
          <Text size="xs">{currentProblem.message}</Text>
        </Callout>
      )}

      {currentProblem && !currentDetail && (
        <EmptyState icon="warning" title="無法載入這個 Issue" description={currentProblem.message}>
          <Stack gap="sm">
            {currentProblem.next && (
              <Text muted size="xs">
                {currentProblem.next}
              </Text>
            )}
            <Button variant="outline" size="xs" disabled={busy} onPress={refreshDetail}>
              再試一次
            </Button>
          </Stack>
        </EmptyState>
      )}

      {!currentProblem && busy && !currentDetail && <Spinner label="正在載入 Issue" />}

      {currentDetail && currentTriageOpen && (
        <Box border radius="md" padding="sm" background="card">
          <Stack gap="sm">
            <Row justify="between" align="center">
              <Text size="xs" weight="semibold">
                分流
              </Text>
              {updating && <Spinner label="正在更新 Issue" labelHidden />}
            </Row>

            <Row gap="xs" wrap>
              {issue.state === 'open' ? (
                <Button
                  variant="outline"
                  tone="danger"
                  size="xs"
                  disabled={controlsDisabled || currentPending !== null}
                  onPress={() => set(pendingState, 'close')}
                >
                  關閉 Issue
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="xs"
                  disabled={controlsDisabled}
                  onPress={() => changeState('open')}
                >
                  重新開啟 Issue
                </Button>
              )}
              <Button variant="outline" size="xs" disabled={controlsDisabled} onPress={toggleAssign}>
                {isAssignedToMe ? '取消指派給我' : '指派給我'}
              </Button>
            </Row>

            {currentPending === 'close' && (
              <Callout tone="warning" title="要關閉這個 Issue 嗎？">
                <Stack gap="sm">
                  <Text size="xs">選擇 GitHub 要如何標記這次關閉。</Text>
                  <Row gap="xs" wrap>
                    <Button
                      variant="solid"
                      tone="danger"
                      size="xs"
                      disabled={controlsDisabled}
                      onPress={() => changeState('closed', 'completed')}
                    >
                      以「已完成」關閉
                    </Button>
                    <Button
                      variant="outline"
                      tone="danger"
                      size="xs"
                      disabled={controlsDisabled}
                      onPress={() => changeState('closed', 'not planned')}
                    >
                      以「不予處理」關閉
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={controlsDisabled}
                      onPress={() => set(pendingState, null)}
                    >
                      取消
                    </Button>
                  </Row>
                </Stack>
              </Callout>
            )}

            {currentActionProblem && (
              <Callout tone="danger" title="操作失敗">
                <Stack gap="xs">
                  <Text size="xs">{currentActionProblem.message}</Text>
                  {currentActionProblem.next && (
                    <Text muted size="xs">
                      {currentActionProblem.next}
                    </Text>
                  )}
                </Stack>
              </Callout>
            )}

            <Separator />

            <Collapsible
              title="標籤"
              description={issue.labels.length ? issue.labels.map((label) => label.name).join(', ') : '沒有標籤'}
              open={currentLabelsOpen}
              onChange={(open) => {
                set(labelsOpen, open)
                if (open && repo) void loadRepoMeta(repo)
              }}
            >
              {currentMetaLoading ? (
                <Spinner label="正在載入標籤" />
              ) : currentMetaProblem ? (
                <Stack gap="sm">
                  <Callout tone="warning" title="無法載入標籤">
                    <Text size="xs">{currentMetaProblem.message}</Text>
                  </Callout>
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={controlsDisabled}
                    onPress={() => {
                      if (repo) void loadRepoMeta(repo, true)
                    }}
                  >
                    重試
                  </Button>
                </Stack>
              ) : currentMeta ? (
                currentMeta.labels.length ? (
                  <Box maxHeight={220} scroll="y">
                    <Stack gap="xs">
                      {currentMeta.labels.map((label) => (
                        <Checkbox
                          key={label.name}
                          label={label.name}
                          checked={issue.labels.some((currentLabel) => currentLabel.name === label.name)}
                          disabled={controlsDisabled}
                          onChange={(checked) => toggleLabel(label.name, checked)}
                        />
                      ))}
                    </Stack>
                  </Box>
                ) : (
                  <Text muted size="xs">
                    這個儲存庫沒有標籤。
                  </Text>
                )
              ) : null}
            </Collapsible>

            <Collapsible
              title="里程碑"
              description={milestone?.title ?? '沒有里程碑'}
              open={currentMilestoneOpen}
              onChange={(open) => {
                set(milestoneOpen, open)
                if (open && repo) void loadRepoMeta(repo)
              }}
            >
              {currentMetaLoading ? (
                <Spinner label="正在載入里程碑" />
              ) : currentMetaProblem ? (
                <Stack gap="sm">
                  <Callout tone="warning" title="無法載入里程碑">
                    <Text size="xs">{currentMetaProblem.message}</Text>
                  </Callout>
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={controlsDisabled}
                    onPress={() => {
                      if (repo) void loadRepoMeta(repo, true)
                    }}
                  >
                    重試
                  </Button>
                </Stack>
              ) : currentMeta ? (
                <Select
                  label="里程碑"
                  labelHidden
                  value={milestone ? String(milestone.number) : 'none'}
                  disabled={controlsDisabled}
                  options={[
                    { value: 'none', label: '沒有里程碑' },
                    ...currentMeta.milestones.map((milestone) => ({
                      value: String(milestone.number),
                      label: milestone.title
                    }))
                  ]}
                  onChange={changeMilestone}
                />
              ) : null}
            </Collapsible>
          </Stack>
        </Box>
      )}

      {currentDetail && (
        <>
          <Separator />

          <Stack gap="xs">
            <Row gap="xs" align="center">
              <Avatar name={currentDetail.issue.author} />
              <Text size="xs" weight="medium">
                {currentDetail.issue.author ?? '未知'}
              </Text>
              <Text muted size="xs">
                開啟了這個 Issue <RelativeTime at={currentDetail.issue.createdAt} />
              </Text>
            </Row>
            <Box border radius="md" padding="sm" background="card">
              {currentDetail.issue.body.trim() ? (
                <Markdown content={currentDetail.issue.body} />
              ) : (
                <Text muted size="xs">
                  沒有提供說明。
                </Text>
              )}
            </Box>
          </Stack>

          <LinkedPullRequestsCard pullRequests={linkedPullRequests} />

          <Separator />

          <Stack gap="md">
            <Row justify="between" align="center">
              <Row gap="sm" align="center">
                <Text weight="semibold" size="xs">
                  活動
                </Text>
                <Checkbox
                  label="只看留言"
                  checked={currentOnlyComments}
                  onChange={(checked) => set(onlyComments, checked)}
                />
              </Row>
              <Text muted size="xs">
                {currentDetail.issue.comments} 則留言
              </Text>
            </Row>
            {visibleTimeline.length === 0 ? (
              <Text muted size="xs">
                {currentOnlyComments ? '還沒有留言。' : '還沒有活動。'}
              </Text>
            ) : (
              visibleTimeline.map((entry) =>
                entry.kind === 'comment' ? (
                  renderComment(entry.comment, entry.comment.id !== lastCommentId)
                ) : (
                  <EventRow key={`event-${entry.event.id}`} event={entry.event} />
                )
              )
            )}
            {currentDetail.commentsHasMore && (
              <Stack gap="sm">
                {currentCommentsProblem && (
                  <Callout tone="warning" title="無法載入更多留言">
                    <Text size="xs">{currentCommentsProblem.message}</Text>
                  </Callout>
                )}
                <Row justify="between" align="center">
                  <Text muted size="xs">
                    已載入 {currentDetail.comments.length} 則留言
                  </Text>
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={controlsDisabled || commentsBusy}
                    onPress={() => void loadMoreComments()}
                  >
                    {commentsBusy ? '載入中…' : '載入更多留言'}
                  </Button>
                </Row>
              </Stack>
            )}
          </Stack>

          {!currentReply && (
            <>
              <Separator />
              <Stack gap="sm">
                <Text weight="semibold" size="xs">
                  新增留言
                </Text>
                <CommentEditor
                  disabled={controlsDisabled}
                  label="留言"
                  placeholder="寫下留言"
                  rows={4}
                  onSubmit={submitComment}
                />
              </Stack>
            </>
          )}
        </>
      )}
    </Stack>
  )
}

export default function Panel() {
  if (panelVisible) noteVisibility(read(panelVisible))
  const currentIssue = read(selected)
  return currentIssue ? <IssueDetailView issue={currentIssue} /> : <IssueListView />
}
