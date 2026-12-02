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

const DEFAULT_LIMIT = 20
const COMMENT_PAGE_SIZE = 20
const MAX_VISIBLE = 300
const PANEL_CACHE_TTL = 3 * 60_000

const snapshot = atom<IssuesSnapshot | null>(null)
const problem = atom<IssuesProblem | null>(null)
const loading = atom(false)
const activeWorkspace = atom<string | null>(null)
const filter = atom<IssueFilter>('filter', 'open', { persist: 'plugin' })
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
      set(metaProblem, response.problem ?? { code: 'meta', message: 'Could not load labels and milestones.' })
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
      : 'The plugin worker did not answer.'
  if (code === 'timeout') {
    return {
      code,
      message: 'GitHub took too long to answer.',
      next: 'Try again in a moment.'
    }
  }
  if (code === 'capability_denied' || code === 'not_permitted') {
    return {
      code,
      message: 'The plugin is missing a permission it needs.',
      next: 'Approve the plugin in Settings → Plugins, then refresh.'
    }
  }
  return { code, message, next: 'Try again, or check the plugin logs.' }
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
          message: 'The worker did not return any issues.',
          next: 'Try refreshing.'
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
    queuedDetail = { issue, repo, refresh }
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
          message: 'The worker did not return this issue.',
          next: 'Try again.'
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
        response.problem ?? { code: 'agents', message: 'Could not load installed agents.' }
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
            message: 'Could not load branches.',
            next: 'Type the base branch instead.'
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
      message: 'Enter an issue title.',
      next: 'The description can be empty.'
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
      message: 'Enter a workspace name.',
      next: 'Use letters, numbers, dashes or underscores.'
    })
    return
  }

  const agent = read(startAgent)
  if (!agent) {
    set(startProblem, {
      code: 'agent_required',
      message: 'Choose an agent to start.',
      next: 'Pick an installed agent in the Agent field.'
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
  if (!isIssueFilter(read(filter))) set(filter, 'open')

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
      return 'Working'
    case 'needs-input':
      return 'Needs input'
    case 'done':
      return 'Done'
    case 'active':
      return 'Active'
    case 'inactive':
      return 'Idle'
    default:
      return 'Linked'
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
      return 'Working'
    case 'blocked':
      return 'Blocked'
    case 'waiting':
      return 'Waiting'
    case 'done':
      return 'Done'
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
        ? 'Agent needs you'
        : `Agent ${linkedAgentStateLabel(state).toLowerCase()}`
      : `${agents.length} agents · ${state === 'waiting' ? 'needs you' : linkedAgentStateLabel(state).toLowerCase()}`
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
  return `PR #${pullRequest.number} merged · ${pullRequest.title}`
}

function mergedWorkspacesStatus(workspaces: LinkedWorkspace[]): WorkspaceStatus {
  return {
    label: 'Merged',
    tone: 'success',
    tooltip:
      workspaces
        .map((workspace) =>
          workspace.pullRequest
            ? linkedPullRequestTooltip(workspace.pullRequest)
            : `${workspace.name} · Merged`
        )
        .join('\n') || 'Merged',
    icon: 'check',
    merged: true
  }
}

function workspaceStatus(workspace: LinkedWorkspace): WorkspaceStatus {
  if (workspace.merged) {
    return {
      label: 'Merged',
      tone: 'success',
      tooltip: workspace.pullRequest
        ? linkedPullRequestTooltip(workspace.pullRequest)
        : `${workspace.name} · Merged`,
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
    ? 'Merged'
    : workspaces.length > 1
      ? `${workspaces.length} workspaces`
      : status?.label ?? ''
  const statusTooltip = status
    ? workspaces.length > 1 && !allMerged
      ? `${workspaces.length} workspaces\n${status.tooltip}`
      : status.tooltip
    : 'Open workspace'
  const mergedPr = allMerged
    ? workspaces.find((workspace) => workspace.merged && workspace.pullRequest)
        ?.pullRequest ?? null
    : primaryStatus?.merged
      ? primary?.pullRequest ?? null
      : null
  const statusIcon = allMerged ? 'check' : status?.icon ?? 'branch'
  const statusLabelText = mergedPr
    ? `Open merged pull request #${mergedPr.number} on GitHub`
    : `Open workspace for issue #${issue.number}`
  return (
    <Stack gap="sm">
      <Row gap="xs" align="center">
        <Box grow>
          <List label={`Issue #${issue.number}`}>
            <ListItem
              icon={issue.state === 'closed' ? 'check' : 'info'}
              onPress={() => showDetail(issue)}
            >
              <Stack gap="xs">
                <Text size="sm" weight="semibold">
                  {issue.title}
                </Text>
                <Row gap="xs" align="center" wrap>
                  <Text muted size="xs">
                    #{issue.number} {issue.state === 'closed' ? 'closed' : 'opened'}{' '}
                    <RelativeTime at={issue.state === 'closed' ? issue.updatedAt : issue.createdAt} /> by{' '}
                    {issue.author ?? 'unknown'}
                  </Text>
                  {issue.comments > 0 && (
                    <Text muted size="xs">
                      · {issue.comments} {issue.comments === 1 ? 'comment' : 'comments'}
                    </Text>
                  )}
                  {primary && <Badge tone={statusTone}>{statusLabel}</Badge>}
                </Row>
              </Stack>
            </ListItem>
          </List>
        </Box>
        {primary && (
          <IconButton
            icon={statusIcon}
            label={statusLabelText}
            tooltip={statusTooltip}
            size="sm"
            variant="ghost"
            tone={statusTone}
            onPress={() =>
              mergedPr ? openIssue(mergedPr.url) : openWorkspace(primary)
            }
          />
        )}
        <IconButton
          icon="open-external"
          label={`Open issue #${issue.number} on GitHub`}
          tooltip="Open on GitHub"
          size="sm"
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
  const visibleIssues = (current?.issues ?? []).filter((issue) => {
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
      ? 'Detecting repository…'
      : 'No repository detected'

  const repoIssuesUrl = current
    ? `https://${current.repo.host}/${current.repo.owner}/${current.repo.name}/issues`
    : null

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Stack gap="xs">
          <Heading level={3}>Issues</Heading>
          <Row gap="xs" align="center">
            <Text muted size="xs">
              {repoLabel}
            </Text>
            {repoIssuesUrl && (
              <IconButton
                icon="open-external"
                label="Open issues on GitHub"
                tooltip="Open issues on GitHub"
                size="sm"
                variant="ghost"
                onPress={() => openIssue(repoIssuesUrl)}
              />
            )}
          </Row>
        </Stack>
        <Row gap="xs" align="center">
          <Badge tone="accent">{countLabel}</Badge>
          {busy ? (
            <Box width={32} height={32} align="center" justify="center" shrink={false}>
              <Spinner label="Loading issues" labelHidden />
            </Box>
          ) : (
            <IconButton
              icon="refresh"
              label="Refresh issues"
              tooltip="Refresh issues"
              onPress={() => void load(true)}
            />
          )}
        </Row>
      </Row>

      <BrowserProblem />
      <WorkspaceProblem />
      <CreatedPromptCard />
      <NeedsInputBanner />

      <Tabs label="Issue state" value={currentFilter} onChange={changeFilter}>
        <Tab value="open" label="Open" />
        <Tab value="closed" label="Closed" />
        <Tab value="all" label="All" />
      </Tabs>

      <Input
        label="Search issues"
        labelHidden
        type="search"
        placeholder={`Search ${currentFilter} issues`}
        value={currentSearch}
        onChange={changeSearch}
        onSubmit={applySearch}
      />

      <Row gap="xs" align="center">
        <Box grow>
          <Select
            label="Sort"
            labelHidden
            value={currentSort}
            disabled={busy}
            options={[
              { value: 'newest', label: 'Newest' },
              { value: 'oldest', label: 'Oldest' },
              { value: 'updated', label: 'Recently updated' },
              { value: 'comments', label: 'Most commented' }
            ]}
            onChange={changeSort}
          />
        </Box>
        <Button
          variant={currentFiltersOpen ? 'solid' : 'outline'}
          size="sm"
          disabled={!current}
          onPress={() => {
            const next = !currentFiltersOpen
            set(filtersOpen, next)
            if (next && current) void loadRepoMeta(current.repo)
          }}
        >
          Filters{activeFilterCount ? ` (${activeFilterCount})` : ''}
        </Button>
      </Row>

      {currentFiltersOpen && (
        <Box border radius="md" padding="sm" background="card">
          <Stack gap="sm">
            <Select
              label="Workspace"
              value={currentWorkspaceFilter || 'all'}
              options={[
                { value: 'all', label: 'Any workspace' },
                { value: 'has', label: 'Has workspace' },
                { value: 'working', label: 'Working' },
                { value: 'needs-input', label: 'Needs input' },
                { value: 'merged', label: 'Merged' }
              ]}
              onChange={(value) => set(workspaceFilter, value === 'all' ? '' : value)}
            />
            <Checkbox
              label="Assigned to me"
              checked={currentAssignedToMe}
              onChange={(checked) => {
                set(assignedToMe, checked)
                if (checked) set(assigneeFilter, '')
                applyQuery()
              }}
            />
            <Checkbox
              label="Created by me"
              checked={currentCreatedByMe}
              onChange={(checked) => {
                set(createdByMe, checked)
                applyQuery()
              }}
            />
            {currentMetaLoading ? (
              <Spinner label="Loading filters" />
            ) : currentMetaProblem ? (
              <Stack gap="sm">
                <Callout tone="warning" title="Couldn't load filters">
                  <Text size="xs">{currentMetaProblem.message}</Text>
                </Callout>
                <Button
                  variant="outline"
                  size="xs"
                  onPress={() => {
                    if (current) void loadRepoMeta(current.repo, true)
                  }}
                >
                  Retry
                </Button>
              </Stack>
            ) : currentMeta ? (
              <>
                <Select
                  label="Label"
                  value={currentLabel || 'any'}
                  options={[
                    { value: 'any', label: 'Any label' },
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
                  label="Assignee"
                  value={currentAssignee || 'any'}
                  options={[
                    { value: 'any', label: 'Anyone' },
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
                  label="Milestone"
                  value={currentMilestone || 'any'}
                  options={[
                    { value: 'any', label: 'Any milestone' },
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
            <Button variant="ghost" size="sm" onPress={clearFilters}>
              Clear filters
            </Button>
          </Stack>
        </Box>
      )}

      {currentProblem && current && (
        <Callout tone="warning" title="Showing cached issues">
          <Text size="xs">{currentProblem.message}</Text>
        </Callout>
      )}

      {currentProblem && !current && (
        <EmptyState icon="warning" title="Couldn't load issues" description={currentProblem.message}>
          <Stack gap="sm">
            {currentProblem.next && (
              <Text muted size="xs">
                {currentProblem.next}
              </Text>
            )}
            <Button variant="outline" size="xs" disabled={busy} onPress={() => void load(true)}>
              Try again
            </Button>
          </Stack>
        </EmptyState>
      )}

      {!currentProblem && busy && !current && <Spinner label="Loading issues" />}

      {!currentProblem && current && current.issues.length === 0 && !busy && (
        <EmptyState
          icon={hasAnyFilter ? 'search' : 'check'}
          title={hasAnyFilter ? 'No matching issues' : currentFilter === 'open' ? 'No open issues' : 'No issues'}
          description={
            hasAnyFilter
              ? 'Try changing the search or filters.'
              : currentFilter === 'open'
                ? 'This GitHub repository has no open issues.'
                : 'Nothing matched this filter.'
          }
        >
          <Button
            variant="outline"
            size="xs"
            disabled={busy}
            onPress={hasAnyFilter ? clearAllQuery : () => void load(true)}
          >
            {hasAnyFilter ? 'Clear search and filters' : 'Refresh'}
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
            title="No issues match this workspace filter"
            description="Choose another workspace filter or clear it."
          >
            <Button
              variant="outline"
              size="xs"
              disabled={busy}
              onPress={() => set(workspaceFilter, '')}
            >
              Clear workspace filter
            </Button>
          </EmptyState>
        )}

      {current && visibleIssues.length > 0 && (
        <Stack gap="none">
          {visibleIssues.map((issue, index) => (
            <IssueRow
              key={issue.number}
              issue={issue}
              last={index === visibleIssues.length - 1}
              workspaces={linkedByIssue.get(issue.number) ?? []}
            />
          ))}
        </Stack>
      )}

      {current && visibleIssues.length > 0 && (
        <Row justify="between" align="center">
          <Text muted size="xs">
            Updated <RelativeTime at={current.fetchedAt} />
          </Text>
          {hasMore && currentLimit < MAX_VISIBLE ? (
            <Button variant="ghost" size="sm" disabled={busy} onPress={loadMore}>
              Load more
            </Button>
          ) : (
            <Text muted size="xs">
              {hasMore ? `Showing first ${MAX_VISIBLE}` : 'End of list'}
            </Text>
          )}
        </Row>
      )}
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

function eventAction(event: IssueEvent) {
  switch (event.event) {
    case 'labeled':
      return (
        <>
          <Text size="xs">added</Text>
          {event.label && <Badge tone={event.label.tone}>{event.label.name}</Badge>}
        </>
      )
    case 'unlabeled':
      return (
        <>
          <Text size="xs">removed</Text>
          {event.label && <Badge tone={event.label.tone}>{event.label.name}</Badge>}
        </>
      )
    case 'assigned':
      return (
        <Text size="xs">
          {event.actor && event.assignee === event.actor
            ? 'self-assigned'
            : `assigned ${event.assignee ? `@${event.assignee}` : ''}`}
        </Text>
      )
    case 'unassigned':
      return (
        <Text size="xs">
          {event.actor && event.assignee === event.actor
            ? 'removed their assignment'
            : `unassigned ${event.assignee ? `@${event.assignee}` : ''}`}
        </Text>
      )
    case 'milestoned':
      return (
        <Text size="xs">
          added this to the{' '}
          <Text weight="medium">{event.milestone ?? 'unknown'}</Text> milestone
        </Text>
      )
    case 'demilestoned':
      return (
        <Text size="xs">
          removed this from the{' '}
          <Text weight="medium">{event.milestone ?? 'unknown'}</Text> milestone
        </Text>
      )
    case 'closed':
      return (
        <Text size="xs">
          closed this
          {event.stateReason ? ` as ${event.stateReason.replace(/_/g, ' ')}` : ''}
        </Text>
      )
    case 'reopened':
      return <Text size="xs">reopened this</Text>
    case 'referenced':
    case 'cross-referenced':
      return event.referenceUrl ? (
        <Link onPress={() => openIssue(event.referenceUrl!)}>referenced this</Link>
      ) : (
        <Text size="xs">referenced this</Text>
      )
    case 'renamed':
      return <Text size="xs">renamed this issue</Text>
    case 'locked':
      return <Text size="xs">locked this</Text>
    case 'unlocked':
      return <Text size="xs">unlocked this</Text>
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
            {event.actor ?? 'someone'}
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
    <Callout tone="warning" title="Couldn't open Orca browser">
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
    <Callout tone="warning" title="Couldn't open workspace">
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
          <Text size="sm" weight="semibold">
            Orca workspace{workspaces.length === 1 ? '' : 's'}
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
                          size="sm"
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
                            ? 'No changes'
                            : `${workspace.changedFiles} ${
                                workspace.changedFiles === 1 ? 'change' : 'changes'
                              }`}
                        </Text>
                      )}
                    </Row>
                  </Stack>
                </Box>
                <Row gap="xs" align="center">
                  {current ? (
                    <Badge tone="neutral">Current</Badge>
                  ) : (
                    <Button
                      variant="outline"
                      size="xs"
                      onPress={() => openWorkspace(workspace)}
                    >
                      Open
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
          ? '1 agent needs input'
          : `${waiting.length} agents need input`
      }
    >
      <Row justify="between" align="center" gap="sm">
        <Text size="xs">
          {first.name} is waiting for you
          {waiting.length > 1 ? ` · ${waiting.length - 1} more` : ''}.
        </Text>
        {isCurrentWorkspace(first) ? (
          <Badge tone="neutral">Current</Badge>
        ) : (
          <Button variant="outline" size="xs" onPress={() => openWorkspace(first)}>
            Open
          </Button>
        )}
      </Row>
    </Callout>
  )
}

function pullRequestStateLabel(state: LinkedPullRequest['state']): string {
  return state === 'merged' ? 'Merged' : state === 'closed' ? 'Closed' : 'Open'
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
          <Text weight="semibold" size="sm">
            Edit issue
          </Text>
          {busy && <Spinner label="Saving issue" labelHidden />}
        </Row>
        <Input
          label="Title"
          value={title}
          maxLength={256}
          disabled={busy}
          onChange={onTitle}
        />
        <Tabs
          label="Issue body mode"
          value={preview ? 'preview' : 'write'}
          onChange={(value) => onPreview(value === 'preview')}
        >
          <Tab value="write" label="Write" />
          <Tab value="preview" label="Preview" />
        </Tabs>
        {preview ? (
          <Box border radius="md" padding="sm" background="card">
            {body.trim() ? (
              <Markdown content={body} />
            ) : (
              <Text muted size="xs">
                No description.
              </Text>
            )}
          </Box>
        ) : (
          <Textarea
            label="Description"
            rows={10}
            value={body}
            disabled={busy}
            onChange={onBody}
          />
        )}
        {problem && (
          <Callout tone="danger" title="Couldn't save issue">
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
          <Button variant="ghost" size="sm" disabled={busy} onPress={onCancel}>
            Cancel
          </Button>
          <Button size="sm" disabled={busy || !title.trim()} onPress={onSave}>
            Save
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
        <Text size="sm" weight="semibold">
          Pull requests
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
                label={`Open pull request #${pullRequest.number} on GitHub`}
                tooltip="Open on GitHub"
                size="sm"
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
            <Text size="sm" weight="semibold">
              {`Agent prompt · #${current.issueNumber}`}
            </Text>
            <Text muted size="xs">
              {current.name} opened with its terminal. Copy this prompt into an agent there;
              nothing is sent automatically.
            </Text>
          </Stack>
          <Button variant="ghost" size="sm" onPress={() => set(createdPrompt, null)}>
            Dismiss
          </Button>
        </Row>
        {current.agentProblem && (
          <Callout tone="warning" title="Worktree created, but the agent didn't start">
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
          label="Agent prompt"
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
              Retry opening workspace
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
        label="Comment mode"
        value={preview ? 'preview' : 'write'}
        onChange={(value) => set(commentPreview, value === 'preview')}
      >
        <Tab value="write" label="Write" />
        <Tab value="preview" label="Preview" />
      </Tabs>
      {preview ? (
        <Box border radius="md" padding="sm" background="card">
          {body.trim() ? (
            <Markdown content={body} />
          ) : (
            <Text muted size="xs">
              Nothing to preview yet.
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
        <Button size="sm" disabled={disabled || !body.trim()} onPress={onSubmit}>
          Comment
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
      <Text weight="semibold" size="sm">
        Edit comment
      </Text>
      <Tabs
        label="Comment edit mode"
        value={preview ? 'preview' : 'write'}
        onChange={(value) => set(editingCommentPreview, value === 'preview')}
      >
        <Tab value="write" label="Write" />
        <Tab value="preview" label="Preview" />
      </Tabs>
      {preview ? (
        <Box border radius="md" padding="sm" background="card">
          {body.trim() ? (
            <Markdown content={body} />
          ) : (
            <Text muted size="xs">
              Nothing to preview yet.
            </Text>
          )}
        </Box>
      ) : (
        <Textarea
          label="Edit comment"
          rows={6}
          value={body}
          disabled={disabled}
          onChange={(value) => set(editingCommentBody, value)}
          onSubmit={onSave}
        />
      )}
      <Row justify="end">
        <Button variant="ghost" size="sm" disabled={disabled} onPress={onCancel}>
          Cancel
        </Button>
        <Button size="sm" disabled={disabled || !body.trim()} onPress={onSave}>
          Save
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
    { value: '__default__', label: 'Repo default' },
    ...(currentBaseBranches ?? []).map((branch) => ({
      value: branch,
      label: branch === currentBaseBranch ? `${branch} (current)` : branch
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
    const header = `> @${comment.author ?? 'unknown'} commented:`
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
        message: 'Write a comment first.',
        next: 'Comments cannot be empty.'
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
                  {comment.author ?? 'unknown'}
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
                      size="sm"
                      disabled={
                        controlsDisabled ||
                        currentEditingComment?.id === comment.id ||
                        !canEdit
                      }
                      tooltip={
                        comment.truncated
                          ? 'Comments over 8,000 characters can only be edited on GitHub.'
                          : undefined
                      }
                      onPress={() => startEditingComment(comment)}
                    >
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      tone="danger"
                      size="xs"
                      disabled={commentActionsDisabled}
                      onPress={() => requestDeleteComment(comment)}
                    >
                      Delete
                    </Button>
                  </>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={controlsDisabled || currentEditingComment?.id === comment.id}
                  onPress={() => quoteComment(comment)}
                >
                  Reply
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
                <Markdown content={comment.body || '_No content._'} />
                {currentDeletingComment?.id === comment.id && (
                  <Callout tone="danger" title="Delete this comment?">
                    <Stack gap="sm">
                      <Text size="xs">This cannot be undone.</Text>
                      <Row justify="end">
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={controlsDisabled}
                          onPress={cancelDeleteComment}
                        >
                          Cancel
                        </Button>
                        <Button
                          variant="solid"
                          tone="danger"
                          size="sm"
                          disabled={controlsDisabled}
                          onPress={deleteCommentNow}
                        >
                          Delete comment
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
                    Replying to {comment.author ?? 'unknown'}
                  </Text>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={controlsDisabled}
                    onPress={clearReply}
                  >
                    Cancel
                  </Button>
                </Row>
                <CommentEditor
                  disabled={controlsDisabled}
                  label="Reply"
                  placeholder="Write a reply"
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
        <Link onPress={clearDetail}>← Back</Link>
        <Row gap="xs" align="center">
          {!currentStartOpen && (
            <Button
              variant="solid"
              size="xs"
              disabled={!currentDetail || currentStartBusy}
              onPress={openStartWork}
            >
              Start Agent
            </Button>
          )}
          {!currentEditOpen && (
            <IconButton
              icon="edit"
              label="Edit issue title and body"
              tooltip="Edit issue"
              variant="ghost"
              size="sm"
              disabled={!currentDetail || updating}
              onPress={openEditIssue}
            />
          )}
          {busy ? (
            <Box width={32} height={32} align="center" justify="center" shrink={false}>
              <Spinner label="Loading issue" labelHidden />
            </Box>
          ) : (
            <IconButton
              icon="refresh"
              label="Refresh issue"
              tooltip="Refresh issue"
              onPress={refreshDetail}
            />
          )}
          <IconButton
            icon="open-external"
            label="Open issue on GitHub"
            tooltip="Open on GitHub"
            variant="outline"
            size="xs"
            onPress={() => openIssue(issue.url)}
          />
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
                {issue.state === 'closed' ? 'Closed' : 'Open'}
              </Badge>
              <Text muted size="xs">
                #{issue.number}
              </Text>
              <Text muted size="xs">
                · {issue.author ?? 'unknown'} opened <RelativeTime at={issue.createdAt} />
              </Text>
              {issue.comments > 0 && (
                <Text muted size="xs">
                  · {issue.comments} {issue.comments === 1 ? 'comment' : 'comments'}
                </Text>
              )}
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
          </Stack>
        </Box>
        <Button
          variant="outline"
          size="xs"
          disabled={!currentDetail}
          tooltip={currentTriageOpen ? 'Hide triage actions' : 'Show triage actions'}
          onPress={() => set(triageOpen, !currentTriageOpen)}
        >
          Triage {currentTriageOpen ? '▴' : '▾'}
        </Button>
      </Row>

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
              <Text weight="semibold" size="sm">
                Start Agent
              </Text>
              {currentStartBusy && <Spinner label="Starting agent" labelHidden />}
            </Row>
            <Text muted size="xs">
              Creates an Orca worktree linked to issue #{issue.number} and starts the selected agent
              with the prompt. The new workspace opens automatically.
            </Text>
            <Input
              label="Workspace name"
              value={currentStartName}
              disabled={currentStartBusy}
              onChange={(value) => set(startName, value)}
            />
            {currentBaseBranches !== null ? (
              <Select
                label="Base branch"
                value={currentStartBase === '' ? '__default__' : currentStartBase}
                disabled={currentStartBusy}
                options={baseBranchOptions}
                onChange={(value) => set(startBase, value === '__default__' ? '' : value)}
              />
            ) : (
              <Input
                label="Base branch"
                placeholder="Repo default"
                value={currentStartBase}
                disabled={currentStartBusy}
                onChange={(value) => set(startBase, value)}
              />
            )}
            {currentBranchesLoading && <Spinner label="Loading branches" />}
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
                  No local branches found. This repository may have no commits yet.
                </Text>
              )}
            {currentAgentsLoading && <Spinner label="Loading agents" />}
            {currentAgentsProblem && (
              <Callout tone="warning" title="Couldn't load installed agents">
                <Stack gap="sm">
                  <Text size="xs">{currentAgentsProblem.message}</Text>
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={currentStartBusy}
                    onPress={() => void loadAgents(true)}
                  >
                    Retry
                  </Button>
                </Stack>
              </Callout>
            )}
            {!currentAgentsLoading &&
              !currentAgentsProblem &&
              currentAgents &&
              currentAgents.length === 0 && (
                <Callout tone="warning" title="No agents installed">
                  Install an agent in Orca to start work.
                </Callout>
              )}
            {currentAgents && currentAgents.length > 0 && (
              <Select
                label="Agent"
                placeholder="Choose an agent"
                value={startAgentValue}
                disabled={currentStartBusy}
                options={startAgentOptions}
                onChange={(value) => set(startAgent, value)}
              />
            )}
            {currentStartPromptOpen && (
              <Stack gap="xs">
                <Tabs
                  label="Prompt mode"
                  value={currentStartPromptPreview ? 'preview' : 'write'}
                  onChange={(value) => set(startPromptPreview, value === 'preview')}
                >
                  <Tab value="write" label="Write" />
                  <Tab value="preview" label="Preview" />
                </Tabs>
                {currentStartPromptPreview ? (
                  <>
                    <CodeView code={promptPreview} label="Prompt preview" wrap maxHeight="md" />
                    <Text muted size="xs">
                      This is exactly what will be sent to the agent.
                    </Text>
                  </>
                ) : (
                  <>
                    <Textarea
                      label="Prompt"
                      rows={8}
                      value={currentStartPromptText}
                      onChange={(value) => set(startPromptText, value)}
                    />
                    <Text muted size="xs">
                      Issue title, repository, URL, labels and milestone are added automatically.
                      Edit only the task text here.
                    </Text>
                  </>
                )}
              </Stack>
            )}
            {currentStartProblem && (
              <Callout tone="danger" title="Couldn't start agent">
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
              <Callout tone="success" title="Workspace created">
                <Text size="xs">
                  {[currentStartResult.path, currentStartResult.branch]
                    .filter(Boolean)
                    .join(' · ') || 'The worktree was created.'}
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
                {currentStartPromptOpen ? 'Hide prompt' : 'Show prompt'}
              </Button>
              <Row gap="xs" align="center">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={currentStartBusy}
                  onPress={() => set(startOpen, false)}
                >
                  {currentStartResult ? 'Close' : 'Cancel'}
                </Button>
                <Button size="sm" disabled={!canStart} onPress={startIssue}>
                  Start agent
                </Button>
              </Row>
            </Row>
          </Stack>
        </Box>
      )}

      {currentProblem && currentDetail && (
        <Callout tone="warning" title="Showing cached details">
          <Text size="xs">{currentProblem.message}</Text>
        </Callout>
      )}

      {currentProblem && !currentDetail && (
        <EmptyState icon="warning" title="Couldn't load this issue" description={currentProblem.message}>
          <Stack gap="sm">
            {currentProblem.next && (
              <Text muted size="xs">
                {currentProblem.next}
              </Text>
            )}
            <Button variant="outline" size="xs" disabled={busy} onPress={refreshDetail}>
              Try again
            </Button>
          </Stack>
        </EmptyState>
      )}

      {!currentProblem && busy && !currentDetail && <Spinner label="Loading issue" />}

      {currentDetail && currentTriageOpen && (
        <Box border radius="md" padding="sm" background="card">
          <Stack gap="sm">
            <Row justify="between" align="center">
              <Text size="xs" weight="semibold">
                Triage
              </Text>
              {updating && <Spinner label="Updating issue" labelHidden />}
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
                  Close issue
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="xs"
                  disabled={controlsDisabled}
                  onPress={() => changeState('open')}
                >
                  Reopen issue
                </Button>
              )}
              <Button variant="outline" size="xs" disabled={controlsDisabled} onPress={toggleAssign}>
                {isAssignedToMe ? 'Unassign me' : 'Assign to me'}
              </Button>
            </Row>

            {currentPending === 'close' && (
              <Callout tone="warning" title="Close this issue?">
                <Stack gap="sm">
                  <Text size="xs">Choose how GitHub should mark it closed.</Text>
                  <Row gap="xs" wrap>
                    <Button
                      variant="solid"
                      tone="danger"
                      size="sm"
                      disabled={controlsDisabled}
                      onPress={() => changeState('closed', 'completed')}
                    >
                      Close as completed
                    </Button>
                    <Button
                      variant="outline"
                      tone="danger"
                      size="xs"
                      disabled={controlsDisabled}
                      onPress={() => changeState('closed', 'not planned')}
                    >
                      Close as not planned
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={controlsDisabled}
                      onPress={() => set(pendingState, null)}
                    >
                      Cancel
                    </Button>
                  </Row>
                </Stack>
              </Callout>
            )}

            {currentActionProblem && (
              <Callout tone="danger" title="Action failed">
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
              title="Labels"
              description={issue.labels.length ? issue.labels.map((label) => label.name).join(', ') : 'No labels'}
              open={currentLabelsOpen}
              onChange={(open) => {
                set(labelsOpen, open)
                if (open && repo) void loadRepoMeta(repo)
              }}
            >
              {currentMetaLoading ? (
                <Spinner label="Loading labels" />
              ) : currentMetaProblem ? (
                <Stack gap="sm">
                  <Callout tone="warning" title="Couldn't load labels">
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
                    Retry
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
                    This repository has no labels.
                  </Text>
                )
              ) : null}
            </Collapsible>

            <Collapsible
              title="Milestone"
              description={milestone?.title ?? 'No milestone'}
              open={currentMilestoneOpen}
              onChange={(open) => {
                set(milestoneOpen, open)
                if (open && repo) void loadRepoMeta(repo)
              }}
            >
              {currentMetaLoading ? (
                <Spinner label="Loading milestones" />
              ) : currentMetaProblem ? (
                <Stack gap="sm">
                  <Callout tone="warning" title="Couldn't load milestones">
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
                    Retry
                  </Button>
                </Stack>
              ) : currentMeta ? (
                <Select
                  label="Milestone"
                  labelHidden
                  value={milestone ? String(milestone.number) : 'none'}
                  disabled={controlsDisabled}
                  options={[
                    { value: 'none', label: 'No milestone' },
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
                {currentDetail.issue.author ?? 'unknown'}
              </Text>
              <Text muted size="xs">
                opened this issue <RelativeTime at={currentDetail.issue.createdAt} />
              </Text>
            </Row>
            <Box border radius="md" padding="sm" background="card">
              {currentDetail.issue.body.trim() ? (
                <Markdown content={currentDetail.issue.body} />
              ) : (
                <Text muted size="xs">
                  No description provided.
                </Text>
              )}
            </Box>
          </Stack>

          <LinkedPullRequestsCard pullRequests={linkedPullRequests} />

          <Separator />

          <Stack gap="md">
            <Row justify="between" align="center">
              <Row gap="sm" align="center">
                <Text weight="semibold" size="sm">
                  Activity
                </Text>
                <Checkbox
                  label="Only comments"
                  checked={currentOnlyComments}
                  onChange={(checked) => set(onlyComments, checked)}
                />
              </Row>
              <Text muted size="xs">
                {currentDetail.issue.comments}{' '}
                {currentDetail.issue.comments === 1 ? 'comment' : 'comments'}
              </Text>
            </Row>
            {visibleTimeline.length === 0 ? (
              <Text muted size="xs">
                {currentOnlyComments ? 'No comments yet.' : 'No activity yet.'}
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
                  <Callout tone="warning" title="Couldn't load more comments">
                    <Text size="xs">{currentCommentsProblem.message}</Text>
                  </Callout>
                )}
                <Row justify="between" align="center">
                  <Text muted size="xs">
                    {currentDetail.comments.length} comments loaded
                  </Text>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={controlsDisabled || commentsBusy}
                    onPress={() => void loadMoreComments()}
                  >
                    {commentsBusy ? 'Loading…' : 'Load more comments'}
                  </Button>
                </Row>
              </Stack>
            )}
          </Stack>

          {!currentReply && (
            <>
              <Separator />
              <Stack gap="sm">
                <Text weight="semibold" size="sm">
                  Add a comment
                </Text>
                <CommentEditor
                  disabled={controlsDisabled}
                  label="Comment"
                  placeholder="Leave a comment"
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
