// The plugin's worker. Orca starts it on the panel's first request and transpiles this file when
// it loads. It reads the focused workspace, finds its GitHub repository and asks `gh` for issues.
import type { OrcaWorkerApi } from 'orca/worker'
import {
  commentOnIssue,
  createIssue,
  deleteIssueComment,
  detectRepo,
  fetchIssueComments,
  fetchIssueDetail,
  fetchIssues,
  fetchRepoMeta,
  problemForGhError,
  setIssueAssigneeMe,
  setIssueLabel,
  setIssueMilestone,
  setIssuePriority,
  setIssueState,
  setIssueStatus,
  updateIssue,
  updateIssueComment,
  type IssueListOptions,
  type WorkspaceInfo
} from './github'
import { openInOrcaBrowser } from './orca-browser'
import {
  countNeedsInputWorkspaces,
  listInstalledAgents,
  listLinkedWorkspaces,
  openWorktree,
  startWork
} from './orca-work'
import { listBranches } from './git-branches'
import { BOARD_PATH, ensureBoardFile } from './board-file'
import { isTodoPriority, isTodoStatus, NOTE_LABEL } from './kanso'
import {
  isIssueFilter,
  type IssueActionResult,
  type IssueLabelsResult,
  type IssueDetailSnapshot,
  type IssueFilter,
  type IssueSort,
  type IssuesProblem,
  type IssuesSnapshot,
  type RepoMeta,
  type RepoRef
} from './protocol'

const CACHE_TTL_MS = 3 * 60_000
const CACHE_VERSION = 'v10'
const MAX_COMMENT_LENGTH = 65_536
let statusTimer: ReturnType<typeof setInterval> | null = null
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 500

type CachedRepoMeta = RepoMeta & { fetchedAt: number }

const listMemory = new Map<string, IssuesSnapshot>()
const detailMemory = new Map<string, IssueDetailSnapshot>()
const metaMemory = new Map<string, CachedRepoMeta>()

const noWorkspace: IssuesProblem = {
  code: 'no_workspace',
  message: '目前沒有選取任何 Orca 工作區。',
  next: '請先開啟一個專案，然後重新整理。'
}

function noRepoProblem(workspace: WorkspaceInfo): IssuesProblem {
  if (workspace.hostId && workspace.hostId !== 'local') {
    return {
      code: 'remote_workspace',
      message: '這個工作區在另一台機器上執行，因此無法偵測它的 GitHub 儲存庫。',
      next: '請在 Orca 開啟該 GitHub 專案，或使用本機的複本。'
    }
  }
  return {
    code: 'no_github_repo',
    message: '這個工作區沒有連結到任何 GitHub 儲存庫。',
    next: '請開啟一個 GitHub 專案，或為這個複本加上 GitHub 遠端。'
  }
}

function normalizeLimit(value: unknown): number {
  const number = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : DEFAULT_LIMIT
  return Math.max(1, Math.min(MAX_LIMIT, number || DEFAULT_LIMIT))
}

function normalizeCommentsLimit(value: unknown): number {
  const number = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : 20
  return Math.max(20, Math.min(200, number || 20))
}

function normalizeSearch(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 200) : ''
}

function isIssueSort(value: unknown): value is IssueSort {
  return value === 'newest' || value === 'oldest' || value === 'updated' || value === 'comments'
}

function cacheKey(repo: RepoRef, options: IssueListOptions): string {
  const signature = [
    options.filter,
    options.sort,
    options.assignedToMe ? 1 : 0,
    options.createdByMe ? 1 : 0,
    options.search,
    options.label,
    options.assignee,
    options.milestone
  ].join('|')
  return `${CACHE_VERSION}:issues:${repo.host}/${repo.owner}/${repo.name}:${signature}`
}

function detailKey(repo: RepoRef, number: number): string {
  return `${CACHE_VERSION}:detail:${repo.host}/${repo.owner}/${repo.name}/${number}`
}

function metaKey(repo: RepoRef): string {
  return `${CACHE_VERSION}:meta:${repo.host}/${repo.owner}/${repo.name}`
}

function isRepoRef(value: unknown): value is RepoRef {
  if (!value || typeof value !== 'object') return false
  const repo = value as Record<string, unknown>
  return (
    typeof repo.host === 'string' &&
    /^[a-z0-9.-]+$/i.test(repo.host) &&
    typeof repo.owner === 'string' &&
    /^[a-z0-9_.-]+$/i.test(repo.owner) &&
    typeof repo.name === 'string' &&
    /^[a-z0-9_.-]+$/i.test(repo.name)
  )
}

function isSnapshot(value: unknown): value is IssuesSnapshot {
  if (!value || typeof value !== 'object') return false
  const snapshot = value as Record<string, unknown>
  const repo = snapshot.repo
  if (!repo || typeof repo !== 'object') return false
  const ref = repo as Record<string, unknown>
  return (
    typeof ref.host === 'string' &&
    typeof ref.owner === 'string' &&
    typeof ref.name === 'string' &&
    typeof ref.fullName === 'string' &&
    isIssueFilter(snapshot.filter) &&
    Array.isArray(snapshot.issues) &&
    typeof snapshot.fetchedAt === 'number' &&
    typeof snapshot.hasMore === 'boolean'
  )
}

function trimSnapshot(snapshot: IssuesSnapshot, limit: number): IssuesSnapshot {
  return {
    ...snapshot,
    issues: snapshot.issues.slice(0, limit),
    hasMore: snapshot.hasMore || snapshot.issues.length > limit
  }
}

function isDetailSnapshot(value: unknown): value is IssueDetailSnapshot {
  if (!value || typeof value !== 'object') return false
  const detail = value as Record<string, unknown>
  return (
    !!detail.issue &&
    typeof detail.issue === 'object' &&
    Array.isArray(detail.comments) &&
    Array.isArray(detail.events) &&
    typeof detail.commentsHasMore === 'boolean' &&
    typeof detail.fetchedAt === 'number' &&
    (detail.viewer === null || typeof detail.viewer === 'string')
  )
}

async function readCache(orca: OrcaWorkerApi, key: string): Promise<IssuesSnapshot | null> {
  const memory = listMemory.get(key)
  if (memory) return memory
  try {
    const value = await orca.storage.get(key)
    if (!isSnapshot(value)) return null
    listMemory.set(key, value)
    return value
  } catch (error) {
    orca.log(`GitHub Issues: could not read the cache: ${String(error)}`)
    return null
  }
}

async function saveCache(orca: OrcaWorkerApi, key: string, snapshot: IssuesSnapshot): Promise<void> {
  listMemory.set(key, snapshot)
  try {
    await orca.storage.set(key, snapshot)
  } catch (error) {
    orca.log(`GitHub Issues: could not save the cache: ${String(error)}`)
  }
}

async function readDetailCache(orca: OrcaWorkerApi, key: string): Promise<IssueDetailSnapshot | null> {
  const memory = detailMemory.get(key)
  if (memory) return memory
  try {
    const value = await orca.storage.get(key)
    if (!isDetailSnapshot(value)) return null
    detailMemory.set(key, value)
    return value
  } catch (error) {
    orca.log(`GitHub Issues: could not read the detail cache: ${String(error)}`)
    return null
  }
}

async function saveDetailCache(
  orca: OrcaWorkerApi,
  key: string,
  detail: IssueDetailSnapshot
): Promise<void> {
  detailMemory.set(key, detail)
  try {
    await orca.storage.set(key, detail)
  } catch (error) {
    orca.log(`GitHub Issues: could not save the detail cache: ${String(error)}`)
  }
}

function isRepoMeta(value: unknown): value is CachedRepoMeta {
  if (!value || typeof value !== 'object') return false
  const meta = value as Record<string, unknown>
  return (
    Array.isArray(meta.labels) &&
    Array.isArray(meta.milestones) &&
    Array.isArray(meta.assignees) &&
    typeof meta.fetchedAt === 'number'
  )
}

async function readMetaCache(orca: OrcaWorkerApi, key: string): Promise<CachedRepoMeta | null> {
  const memory = metaMemory.get(key)
  if (memory) return memory
  try {
    const value = await orca.storage.get(key)
    if (!isRepoMeta(value)) return null
    metaMemory.set(key, value)
    return value
  } catch (error) {
    orca.log(`GitHub Issues: could not read repo metadata: ${String(error)}`)
    return null
  }
}

async function saveMetaCache(orca: OrcaWorkerApi, key: string, meta: CachedRepoMeta): Promise<void> {
  metaMemory.set(key, meta)
  try {
    await orca.storage.set(key, meta)
  } catch (error) {
    orca.log(`GitHub Issues: could not save repo metadata: ${String(error)}`)
  }
}

function issueTarget(input: unknown): { repo: RepoRef; number: number } | null {
  if (!input || typeof input !== 'object') return null
  const value = input as { repo?: unknown; number?: unknown }
  if (!isRepoRef(value.repo)) return null
  if (typeof value.number !== 'number' || !Number.isInteger(value.number) || value.number <= 0) {
    return null
  }
  return { repo: value.repo, number: value.number }
}

function issueCommentId(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null
  const value = (input as { commentId?: unknown }).commentId
  return typeof value === 'string' && /^\d+$/.test(value) ? value : null
}

function invalidTarget(): IssueActionResult {
  return {
    problem: {
      code: 'invalid_issue',
      message: '這個 Issue 無效。',
      next: '請重新整理 Issue 後再試一次。'
    }
  }
}

function invalidAction(message: string): IssueActionResult {
  return {
    problem: {
      code: 'invalid_action',
      message,
      next: '請修正輸入內容後再試一次。'
    }
  }
}

async function invalidateDetailCache(
  orca: OrcaWorkerApi,
  repo: RepoRef,
  number: number
): Promise<void> {
  const key = detailKey(repo, number)
  detailMemory.delete(key)
  try {
    await orca.storage.delete(key)
  } catch (error) {
    orca.log(`GitHub Issues: could not clear the detail cache: ${String(error)}`)
  }
}

/** Drops every cached list of this repo, so the next list request asks GitHub. */
async function invalidateListCache(orca: OrcaWorkerApi, repo: RepoRef): Promise<void> {
  const prefix = `${CACHE_VERSION}:issues:${repo.host}/${repo.owner}/${repo.name}:`
  for (const key of [...listMemory.keys()]) {
    if (key.startsWith(prefix)) listMemory.delete(key)
  }
  try {
    for (const key of await orca.storage.keys()) {
      if (key.startsWith(prefix)) await orca.storage.delete(key)
    }
  } catch (error) {
    orca.log(`GitHub Issues: could not clear the list cache: ${String(error)}`)
  }
}

type LabelsOutcome = { labels: NonNullable<IssueLabelsResult['labels']>; state: 'open' | 'closed' }

async function runLabelsAction(
  orca: OrcaWorkerApi,
  target: { repo: RepoRef; number: number },
  work: () => Promise<LabelsOutcome>
): Promise<IssueLabelsResult> {
  const outcome: { value: LabelsOutcome | null } = { value: null }
  const action = await runAction(orca, target, async () => {
    outcome.value = await work()
    await invalidateListCache(orca, target.repo)
  })
  if (action.problem || !outcome.value) return { problem: action.problem }
  return { ok: true, labels: outcome.value.labels, state: outcome.value.state }
}

async function runAction(
  orca: OrcaWorkerApi,
  target: { repo: RepoRef; number: number },
  work: () => Promise<void>
): Promise<IssueActionResult> {
  try {
    await work()
    await invalidateDetailCache(orca, target.repo, target.number)
    return { ok: true }
  } catch (error) {
    const problem = problemForGhError(error)
    orca.log(`GitHub Issues: action failed: ${problem.code}: ${problem.message}`)
    return { problem }
  }
}

async function resolveWorkspace(
  orca: OrcaWorkerApi,
  requestedId: string | undefined
): Promise<{ workspace: WorkspaceInfo } | { problem: IssuesProblem }> {
  let workspaceId = requestedId?.trim()
  if (!workspaceId) {
    const context = await orca.host.call('workspace.readContext')
    workspaceId = context?.workspaceId
  }
  if (!workspaceId) return { problem: noWorkspace }

  const { workspaces } = await orca.host.call('workspace.list', {})
  const row = workspaces.find((workspace) => workspace.id === workspaceId)
  if (!row) {
    return {
      problem: {
        code: 'no_workspace',
        message: '目前選取的工作區已經不在了。',
        next: '請切換到某個專案，然後重新整理。'
      }
    }
  }
  return {
    workspace: {
      id: row.id,
      path: row.path,
      projectId: row.projectId,
      hostId: row.hostId,
      name: row.name
    }
  }
}

/** Opens the full-page board editor in a tab of the (focused) workspace. */
async function openBoard(
  orca: OrcaWorkerApi,
  requestedId: string | undefined
): Promise<IssueActionResult> {
  const resolved = await resolveWorkspace(orca, requestedId)
  if ('problem' in resolved) return { problem: resolved.problem }
  const workspace = resolved.workspace
  if (workspace.hostId && workspace.hostId !== 'local') {
    return {
      problem: {
        code: 'remote_board',
        message: '整頁看板只能開在這台電腦上的工作區。',
        next: '請切換到本機的專案，或先用側欄的清單。'
      }
    }
  }
  try {
    await ensureBoardFile(workspace.path)
  } catch (error) {
    orca.log(`GitHub Issues: could not prepare the board file: ${String(error)}`)
    return {
      problem: {
        code: 'board_file',
        message: '無法在工作區建立看板用的佔位檔（.orca-issues 資料夾）。',
        next: '請確認這個資料夾可以寫入，然後再試一次。'
      }
    }
  }
  try {
    await orca.host.call('editor.open', { workspaceId: workspace.id, path: BOARD_PATH })
    return { ok: true }
  } catch (error) {
    const code = (error as { code?: string } | null)?.code
    orca.log(`GitHub Issues: could not open the board: ${String(error)}`)
    return {
      problem: {
        code: 'board_open',
        message:
          code === 'capability_denied' || code === 'consent_required'
            ? '外掛還沒取得「開啟編輯器分頁」的權限（workspace:write）。'
            : '無法開啟整頁看板。',
        next:
          code === 'capability_denied' || code === 'consent_required'
            ? '請到 Orca 的外掛設定允許這個權限，然後再試一次。'
            : '看板只能在 Orca 桌面版開啟；請再試一次。'
      }
    }
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('board.open', async (input) =>
    openBoard(orca, typeof input?.workspaceId === 'string' ? input.workspaceId : undefined)
  )

  orca.commands.register('github-issues.open-board', async () => {
    const result = await openBoard(orca, undefined)
    return result.problem ? result.problem.message : '已開啟 Issue 看板。'
  })

  orca.panels.handle('issues.list', async (input) => {
    const request = input ?? {}
    const filter = isIssueFilter(request.filter) ? request.filter : 'open'
    const limit = normalizeLimit(request.limit)
    const requestedId = typeof request.workspaceId === 'string' ? request.workspaceId : undefined
    const search = normalizeSearch(request.search)
    const sort = isIssueSort(request.sort) ? request.sort : 'newest'
    const assignedToMe = request.assignedToMe === true
    const createdByMe = request.createdByMe === true
    const label = normalizeSearch(request.label)
    const assignee = normalizeSearch(request.assignee)
    const milestone = normalizeSearch(request.milestone)

    const resolved = await resolveWorkspace(orca, requestedId)
    if ('problem' in resolved) return { problem: resolved.problem }
    const workspace = resolved.workspace

    const repo = await detectRepo(workspace)
    if (!repo) return { problem: noRepoProblem(workspace) }

    const options: IssueListOptions = {
      filter,
      search,
      sort,
      assignedToMe,
      createdByMe,
      label,
      assignee,
      milestone,
      limit
    }
    const key = cacheKey(repo, options)
    const cached = await readCache(orca, key)
    const fresh = cached !== null && Date.now() - cached.fetchedAt < CACHE_TTL_MS
    if (cached && fresh && !request.refresh && (cached.issues.length >= limit || !cached.hasMore)) {
      return {
        snapshot: trimSnapshot(
          { ...cached, repoId: workspace.projectId ?? null },
          limit
        )
      }
    }

    const fetchLimit = Math.min(MAX_LIMIT, Math.max(limit, cached?.issues.length ?? 0))
    try {
      const result = await fetchIssues(repo, { ...options, limit: fetchLimit })
      const snapshot: IssuesSnapshot = {
        repo: { ...repo, fullName: `${repo.owner}/${repo.name}` },
        repoId: workspace.projectId ?? null,
        filter,
        issues: result.issues,
        fetchedAt: Date.now(),
        hasMore: result.hasMore,
        totalCount: result.totalCount
      }
      await saveCache(orca, key, snapshot)
      return { snapshot: trimSnapshot(snapshot, limit) }
    } catch (error) {
      const problem = problemForGhError(error)
      orca.log(`GitHub Issues: ${problem.code}: ${problem.message}`)
      if (cached) {
        return {
          snapshot: {
            ...trimSnapshot(
              { ...cached, repoId: workspace.projectId ?? null },
              limit
            ),
            stale: true
          },
          problem
        }
      }
      return { problem }
    }
  })

  orca.panels.handle('issues.detail', async (input) => {
    const repo = input?.repo
    const number = input?.number
    if (!isRepoRef(repo) || typeof number !== 'number' || !Number.isInteger(number) || number <= 0) {
      return {
        problem: {
          code: 'invalid_issue',
          message: '這個 Issue 無效。',
          next: '請重新整理 Issue 清單後再試一次。'
        }
      }
    }

    const key = detailKey(repo, number)
    const commentsLimit = normalizeCommentsLimit(input?.commentsLimit)
    const cached = await readDetailCache(orca, key)
    if (
      cached &&
      input?.refresh !== true &&
      Date.now() - cached.fetchedAt < CACHE_TTL_MS &&
      (cached.comments.length >= commentsLimit || !cached.commentsHasMore)
    ) {
      return { detail: cached }
    }

    try {
      const result = await fetchIssueDetail(repo, number, commentsLimit)
      const detail: IssueDetailSnapshot = {
        issue: result.issue,
        comments: result.comments,
        commentsHasMore: result.commentsHasMore,
        events: result.events,
        pullRequests: result.pullRequests,
        fetchedAt: Date.now(),
        viewer: result.viewer
      }
      await saveDetailCache(orca, key, detail)
      return { detail }
    } catch (error) {
      const problem = problemForGhError(error)
      orca.log(`GitHub Issues: ${problem.code}: ${problem.message}`)
      if (cached) return { detail: { ...cached, stale: true }, problem }
      return { problem }
    }
  })

  orca.panels.handle('issues.comments', async (input) => {
    const target = issueTarget(input)
    if (!target) return invalidTarget()
    const page = input?.page
    if (typeof page !== 'number' || !Number.isInteger(page) || page <= 0) {
      return invalidAction('請選擇有效的留言頁數。')
    }
    try {
      const result = await fetchIssueComments(target.repo, target.number, page)
      return { comments: result.comments, hasMore: result.hasMore }
    } catch (error) {
      const problem = problemForGhError(error)
      orca.log(`GitHub Issues: ${problem.code}: ${problem.message}`)
      return { problem }
    }
  })

  orca.panels.handle('agents.installed', async () => listInstalledAgents())

  orca.panels.handle('branches.list', async (input) => {
    const resolved = await resolveWorkspace(orca, input?.workspaceId)
    if ('problem' in resolved) return { problem: resolved.problem }
    const workspace = resolved.workspace
    if (workspace.hostId && workspace.hostId !== 'local') {
      return {
        branches: [],
        current: null,
        problem: {
          code: 'remote_branches',
          message: '只有本機工作區才能列出分支。',
          next: '請改為手動輸入基底分支。'
        }
      }
    }
    return listBranches(workspace.path)
  })

  orca.panels.handle('workspaces.linked', async (input) => {
    const resolved = await resolveWorkspace(orca, input?.workspaceId)
    if ('problem' in resolved) return { problem: resolved.problem }
    const repo = await detectRepo(resolved.workspace)
    return listLinkedWorkspaces(orca, resolved.workspace, repo)
  })

  orca.panels.handle('workspace.repo', async (input) => {
    const resolved = await resolveWorkspace(orca, input?.workspaceId)
    if ('problem' in resolved) return { problem: resolved.problem }
    const workspace = resolved.workspace
    return {
      workspaceId: workspace.id,
      repoId: workspace.projectId ?? null,
      path: workspace.path,
      repo: await detectRepo(workspace)
    }
  })

  orca.panels.handle('work.open', async (input) => {
    const path = typeof input?.path === 'string' ? input.path.trim() : ''
    if (!path) return invalidAction('請選擇要開啟的工作區。')
    return openWorktree(path)
  })

  orca.panels.handle('work.start', async (input) => {
    const repo = input?.repo
    const issue = input?.issue
    if (
      !isRepoRef(repo) ||
      !issue ||
      typeof issue.number !== 'number' ||
      !Number.isInteger(issue.number) ||
      issue.number <= 0 ||
      typeof issue.title !== 'string' ||
      typeof issue.body !== 'string' ||
      typeof issue.url !== 'string' ||
      (issue.milestone !== null && typeof issue.milestone !== 'string') ||
      !Array.isArray(issue.labels) ||
      !issue.labels.every((label) => typeof label === 'string') ||
      (input.promptBody !== undefined && typeof input.promptBody !== 'string') ||
      (input.promptClosing !== undefined && typeof input.promptClosing !== 'string')
    ) {
      return {
        problem: {
          code: 'invalid_issue',
          message: '這個 Issue 無效。',
          next: '請重新整理 Issue 後再試一次。'
        }
      }
    }

    const resolved = await resolveWorkspace(orca, input?.workspaceId)
    if ('problem' in resolved) return { problem: resolved.problem }
    const workspace = resolved.workspace

    return startWork({
      repo,
      repoId: workspace.projectId,
      repoPath: workspace.path,
      issue,
      name: typeof input.name === 'string' ? input.name : '',
      baseBranch: typeof input.baseBranch === 'string' ? input.baseBranch : undefined,
      agent: typeof input.agent === 'string' ? input.agent : undefined,
      promptBody: typeof input.promptBody === 'string' ? input.promptBody : undefined,
      promptClosing:
        typeof input.promptClosing === 'string' ? input.promptClosing : undefined
    })
  })

  orca.panels.handle('browser.open', async (input) => {
    const url = typeof input?.url === 'string' ? input.url.trim() : ''
    if (!url) return invalidAction('請選擇要開啟的 Issue。')
    if (input?.placement !== 'split' && input?.placement !== 'tab') {
      return invalidAction('請選擇分割窗格或分頁。')
    }

    let worktreePath: string | undefined
    if (typeof input.workspaceId === 'string' && input.workspaceId) {
      try {
        const resolved = await resolveWorkspace(orca, input.workspaceId)
        if (
          'workspace' in resolved &&
          (!resolved.workspace.hostId || resolved.workspace.hostId === 'local')
        ) {
          worktreePath = resolved.workspace.path
        }
      } catch {
        // The active tab is still a reasonable fallback for the Orca browser.
      }
    }

    return openInOrcaBrowser(url, input.placement, worktreePath)
  })

  orca.panels.handle('issues.repoMeta', async (input) => {
    const repo = input?.repo
    if (!isRepoRef(repo)) {
      return {
        problem: {
          code: 'invalid_repo',
          message: '這個儲存庫無效。',
          next: '請重新整理 Issue 後再試一次。'
        }
      }
    }

    const key = metaKey(repo)
    const cached = await readMetaCache(orca, key)
    if (cached && input?.refresh !== true && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      return { meta: cached }
    }

    try {
      const meta = await fetchRepoMeta(repo)
      const value: CachedRepoMeta = { ...meta, fetchedAt: Date.now() }
      await saveMetaCache(orca, key, value)
      return { meta: value }
    } catch (error) {
      const problem = problemForGhError(error)
      orca.log(`GitHub Issues: ${problem.code}: ${problem.message}`)
      if (cached) return { meta: cached, problem }
      return { problem }
    }
  })

  orca.panels.handle('issues.comment', async (input) => {
    const target = issueTarget(input)
    if (!target) return invalidTarget()
    const body = typeof input?.body === 'string' ? input.body.trim() : ''
    if (!body) return invalidAction('請先寫下留言。')
    if (body.length > MAX_COMMENT_LENGTH) return invalidAction('這則留言太長了。')
    return runAction(orca, target, () => commentOnIssue(target.repo, target.number, body))
  })

  orca.panels.handle('issues.editComment', async (input) => {
    const target = issueTarget(input)
    if (!target) return invalidTarget()
    const commentId = issueCommentId(input)
    if (!commentId) return invalidAction('請選擇有效的留言。')
    const body = typeof input?.body === 'string' ? input.body.trim() : ''
    if (!body) return invalidAction('請先寫下留言。')
    if (body.length > MAX_COMMENT_LENGTH) return invalidAction('這則留言太長了。')
    return runAction(orca, target, () =>
      updateIssueComment(target.repo, commentId, body)
    )
  })

  orca.panels.handle('issues.deleteComment', async (input) => {
    const target = issueTarget(input)
    if (!target) return invalidTarget()
    const commentId = issueCommentId(input)
    if (!commentId) return invalidAction('請選擇有效的留言。')
    return runAction(orca, target, () =>
      deleteIssueComment(target.repo, commentId)
    )
  })

  orca.panels.handle('issues.setState', async (input) => {
    const target = issueTarget(input)
    if (!target) return invalidTarget()
    const state = input?.state
    if (state !== 'open' && state !== 'closed') return invalidAction('請選擇開啟或關閉。')
    const reason = input?.reason
    if (reason !== undefined && reason !== 'completed' && reason !== 'not planned') {
      return invalidAction('請選擇有效的關閉原因。')
    }
    return runAction(orca, target, () => setIssueState(target.repo, target.number, state, reason))
  })

  orca.panels.handle('issues.update', async (input) => {
    const target = issueTarget(input)
    if (!target) return invalidTarget()
    const title = typeof input?.title === 'string' ? input.title.trim() : ''
    const body = typeof input?.body === 'string' ? input.body : null
    if (!title || body === null) {
      return invalidAction('請輸入 Issue 標題與說明。')
    }
    if (title.length > 256) {
      return invalidAction('Issue 標題請控制在 256 字元以內。')
    }
    return runAction(orca, target, () =>
      updateIssue(target.repo, target.number, title, body)
    )
  })

  orca.panels.handle('issues.assignMe', async (input) => {
    const target = issueTarget(input)
    if (!target) return invalidTarget()
    if (typeof input?.assign !== 'boolean') return invalidAction('請選擇要指派或取消指派。')
    return runAction(orca, target, () =>
      setIssueAssigneeMe(target.repo, target.number, input.assign)
    )
  })

  orca.panels.handle('issues.setLabel', async (input) => {
    const target = issueTarget(input)
    if (!target) return invalidTarget()
    const name = typeof input?.name === 'string' ? input.name.trim() : ''
    if (!name) return invalidAction('請選擇標籤。')
    if (typeof input?.add !== 'boolean') return invalidAction('請選擇要新增或移除標籤。')
    return runAction(orca, target, () => setIssueLabel(target.repo, target.number, name, input.add))
  })

  orca.panels.handle('issues.setStatus', async (input) => {
    const target = issueTarget(input)
    if (!target) return invalidTarget()
    const status = input?.status
    if (!isTodoStatus(status)) return invalidAction('請選擇有效的狀態。')
    return runLabelsAction(orca, target, () => setIssueStatus(target.repo, target.number, status))
  })

  orca.panels.handle('issues.setPriority', async (input) => {
    const target = issueTarget(input)
    if (!target) return invalidTarget()
    const priority = input?.priority
    if (priority !== null && !isTodoPriority(priority)) {
      return invalidAction('請選擇有效的優先度。')
    }
    return runLabelsAction(orca, target, () =>
      setIssuePriority(target.repo, target.number, priority)
    )
  })

  orca.panels.handle('issues.create', async (input) => {
    const repo = input?.repo
    if (!isRepoRef(repo)) {
      return {
        problem: {
          code: 'invalid_repo',
          message: '這個儲存庫無效。',
          next: '請重新整理 Issue 後再試一次。'
        }
      }
    }
    const title = typeof input?.title === 'string' ? input.title.trim() : ''
    if (!title) return invalidAction('請先寫下標題。')
    if (title.length > 256) return invalidAction('標題請控制在 256 字元以內。')
    if (input?.kind !== 'todo' && input?.kind !== 'note') {
      return invalidAction('請選擇要新增待辦或筆記。')
    }
    try {
      const issue = await createIssue(repo, title, input.kind === 'note' ? [NOTE_LABEL] : [])
      await invalidateListCache(orca, repo)
      return { issue }
    } catch (error) {
      const problem = problemForGhError(error)
      orca.log(`GitHub Issues: create failed: ${problem.code}: ${problem.message}`)
      return { problem }
    }
  })

  orca.panels.handle('issues.setMilestone', async (input) => {
    const target = issueTarget(input)
    if (!target) return invalidTarget()
    const milestone = input?.milestone
    if (milestone !== null && (typeof milestone !== 'number' || !Number.isInteger(milestone) || milestone <= 0)) {
      return invalidAction('請選擇有效的里程碑。')
    }
    return runAction(orca, target, () =>
      setIssueMilestone(target.repo, target.number, milestone)
    )
  })

  const refreshNeedsInputStatus = async () => {
    const count = await countNeedsInputWorkspaces(orca)
    try {
      await orca.host.call('statusBar.update', {
        id: 'needs-input',
        text: count > 0 ? (count === 1 ? '1 個需要輸入' : `${count} 個需要輸入`) : '',
        tone: count > 0 ? 'warning' : 'neutral',
        tooltip:
          count === 1
            ? '1 個 GitHub Issue agent 需要你的輸入'
            : count > 0
              ? `${count} 個 GitHub Issue agent 需要你的輸入`
              : '沒有 GitHub Issue agent 需要你的輸入',
        visible: count > 0
      })
    } catch {
      // The status bar item may not be available on an older Orca host.
    }
  }

  void refreshNeedsInputStatus()
  if (statusTimer) clearInterval(statusTimer)
  statusTimer = setInterval(refreshNeedsInputStatus, 20_000)
}

export function deactivate(): void {
  if (statusTimer) clearInterval(statusTimer)
  statusTimer = null
}
