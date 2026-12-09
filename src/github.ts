import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import type {
  GitHubIssue,
  IssueComment,
  IssueDetail,
  IssueEvent,
  IssueFilter,
  IssueLabel,
  IssueSort,
  IssueMilestone,
  IssuesProblem,
  LinkedPullRequest,
  LinkedPullRequestState,
  RepoLabel,
  RepoMeta,
  RepoMilestone,
  RepoRef
} from './protocol'
import {
  applyLabelPlan,
  countChecklist,
  managedLabel,
  priorityLabelPlan,
  stateChangeFor,
  statusLabelPlan,
  type LabelPlan,
  type TodoPriority,
  type TodoStatus
} from './kanso'

const execute = promisify(execFile)
const PAGE_SIZE = 20
const COMMENT_PAGE_SIZE = 20
const BODY_LIMIT = 20_000
const COMMENT_BODY_LIMIT = 8_000
const GH_TIMEOUT_MS = 30_000
const KNOWN_NON_GITHUB_HOSTS = new Set([
  'bitbucket.org',
  'codeberg.org',
  'dev.azure.com',
  'gitea.com',
  'gitlab.com',
  'ssh.dev.azure.com'
])

export type WorkspaceInfo = {
  id: string
  path: string
  projectId?: string | null
  hostId?: string | null
  name?: string
}

function makeRepo(host: string, owner: string, name: string): RepoRef | null {
  const cleanHost = host
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
  const cleanOwner = owner.trim().replace(/^\/+|\/+$/g, '')
  const cleanName = name.trim().replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '')
  if (!cleanHost || !cleanOwner || !cleanName) return null
  if (!/^[a-z0-9.-]+$/i.test(cleanHost)) return null
  if (!/^[a-z0-9_.-]+$/i.test(cleanOwner)) return null
  if (!/^[a-z0-9_.-]+$/i.test(cleanName)) return null
  return { host: cleanHost, owner: cleanOwner, name: cleanName }
}

function isKnownNonGitHubHost(host: string): boolean {
  return KNOWN_NON_GITHUB_HOSTS.has(host.toLowerCase())
}

/** `github:owner/repo` (and `github:host/owner/repo` for an enterprise project). */
export function repoFromProjectId(projectId: string | null | undefined): RepoRef | null {
  if (!projectId || !projectId.startsWith('github:')) return null
  const parts = projectId.slice('github:'.length).split('/').filter(Boolean)
  if (parts.length === 2) return makeRepo('github.com', parts[0], parts[1])
  if (parts.length >= 3) return makeRepo(parts[0], parts[1], parts[2])
  return null
}

/** Understands the remote forms git actually hands us: ssh, scp-like and https. */
export function parseGitHubRemote(remote: string): RepoRef | null {
  const value = remote.trim()
  if (!value) return null

  let host: string | null = null
  let path: string | null = null

  if (value.includes('://')) {
    try {
      const url = new URL(value)
      host = url.hostname
      path = decodeURIComponent(url.pathname)
    } catch {
      return null
    }
  } else {
    const scp = /^(?:[^@/]+@)?([^:/]+):(.+)$/.exec(value)
    if (scp) {
      host = scp[1]
      path = scp[2]
    } else {
      const plain = /^([^/]+\.[^/]+)\/(.+)$/.exec(value)
      if (plain) {
        host = plain[1]
        path = plain[2]
      }
    }
  }

  if (!host || !path || isKnownNonGitHubHost(host)) return null
  const parts = path.replace(/^\/+/, '').replace(/\/+$/, '').split('/').filter(Boolean)
  if (parts.length < 2) return null
  return makeRepo(host, parts[0], parts[1])
}

async function git(path: string, args: string[]): Promise<string> {
  const { stdout } = await execute('git', ['-C', path, ...args], {
    encoding: 'utf8',
    timeout: 5_000,
    maxBuffer: 1024 * 1024
  })
  return stdout.trim()
}

/** Origin first, then any other remote that points at GitHub. */
export async function readGitRemoteUrls(path: string): Promise<string[]> {
  const urls: string[] = []
  try {
    const origin = await git(path, ['remote', 'get-url', 'origin'])
    if (origin) urls.push(origin)
  } catch {
    // No origin: try every remote below.
  }
  try {
    const names = (await git(path, ['remote']))
      .split(/\r?\n/)
      .map((name) => name.trim())
      .filter(Boolean)
    for (const name of names) {
      if (name === 'origin') continue
      try {
        const url = await git(path, ['remote', 'get-url', name])
        if (url && !urls.includes(url)) urls.push(url)
      } catch {
        // A remote without a URL is not useful here.
      }
    }
  } catch {
    // Not a git checkout, or git is unavailable.
  }
  return urls
}

export async function detectRepo(workspace: WorkspaceInfo): Promise<RepoRef | null> {
  const fromProject = repoFromProjectId(workspace.projectId)
  if (fromProject) return fromProject
  // A path on an SSH/runtime host is not readable by this worker.
  if (workspace.hostId && workspace.hostId !== 'local') return null
  for (const remote of await readGitRemoteUrls(workspace.path)) {
    const repo = parseGitHubRemote(remote)
    if (repo) return repo
  }
  return null
}

/** Map a GitHub label colour to the small tone vocabulary components panels use. */
export function labelTone(hex: string): IssueLabel['tone'] {
  const value = hex.replace(/^#/, '').trim()
  if (!/^[0-9a-f]{6}$/i.test(value)) return 'neutral'
  const r = Number.parseInt(value.slice(0, 2), 16)
  const g = Number.parseInt(value.slice(2, 4), 16)
  const b = Number.parseInt(value.slice(4, 6), 16)
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const delta = max - min
  if (delta < 18) return 'neutral'
  let hue: number
  if (max === r) hue = ((g - b) / delta) % 6
  else if (max === g) hue = (b - r) / delta + 2
  else hue = (r - g) / delta + 4
  hue = Math.round(hue * 60)
  if (hue < 0) hue += 360
  if (hue < 20 || hue >= 340) return 'danger'
  if (hue < 55) return 'warning'
  if (hue < 165) return 'success'
  return 'accent'
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function login(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null
  const name = (value as { login?: unknown }).login
  return typeof name === 'string' && name ? name : null
}

function timestamp(value: unknown): number {
  if (typeof value !== 'string') return 0
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/** GitHub's default issue order: newest created first. */
export function sortIssuesNewest(issues: GitHubIssue[]): GitHubIssue[] {
  return [...issues].sort(
    (a, b) => (b.createdAt || b.updatedAt) - (a.createdAt || a.updatedAt) || b.number - a.number
  )
}

export function mapIssue(value: unknown): GitHubIssue | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  // The REST issues endpoint also returns pull requests; the Issues tab does not.
  if (raw.pull_request) return null

  const number = typeof raw.number === 'number' ? raw.number : Number(raw.number)
  const title = text(raw.title)
  const url = text(raw.html_url) || text(raw.url)
  if (!Number.isFinite(number) || !title || !url) return null

  const labels: IssueLabel[] = []
  if (Array.isArray(raw.labels)) {
    const seen = new Set<string>()
    for (const value of raw.labels) {
      const label = typeof value === 'string'
        ? { name: value, color: '' }
        : value && typeof value === 'object'
          ? {
              name: text((value as Record<string, unknown>).name),
              color: text((value as Record<string, unknown>).color)
            }
          : null
      if (!label?.name || seen.has(label.name)) continue
      seen.add(label.name)
      labels.push({ name: label.name, tone: labelTone(label.color) })
    }
  }

  const assignees: string[] = []
  if (Array.isArray(raw.assignees)) {
    for (const value of raw.assignees) {
      const name = login(value)
      if (name && !assignees.includes(name)) assignees.push(name)
    }
  }

  const comments = Array.isArray(raw.comments)
    ? raw.comments.length
    : typeof raw.comments === 'number'
      ? raw.comments
      : 0

  const checklist = countChecklist(text(raw.body))

  return {
    number,
    title,
    state: raw.state === 'closed' ? 'closed' : 'open',
    url,
    author: login(raw.user),
    labels,
    assignees,
    comments,
    createdAt: timestamp(raw.created_at),
    updatedAt: timestamp(raw.updated_at),
    ...(checklist ? { checklist } : {})
  }
}

function mapMilestone(value: unknown): IssueMilestone | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const number = typeof raw.number === 'number' ? raw.number : Number(raw.number)
  const title = text(raw.title)
  if (!Number.isFinite(number) || !title) return null
  return { number, title }
}

export function mapIssueDetail(value: unknown): IssueDetail | null {
  const issue = mapIssue(value)
  if (!issue || !value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  return {
    ...issue,
    body: text(raw.body).slice(0, BODY_LIMIT),
    stateReason: typeof raw.state_reason === 'string' ? raw.state_reason : null,
    milestone: mapMilestone(raw.milestone)
  }
}

export function mapComment(value: unknown): IssueComment | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const id = typeof raw.id === 'number' ? String(raw.id) : text(raw.id)
  const url = text(raw.html_url) || text(raw.url)
  if (!id || !url) return null
  const body = text(raw.body)
  return {
    id,
    author: login(raw.user),
    body: body.slice(0, COMMENT_BODY_LIMIT),
    createdAt: timestamp(raw.created_at),
    url,
    ...(body.length > COMMENT_BODY_LIMIT ? { truncated: true } : {})
  }
}

const VISIBLE_EVENTS = new Set([
  'assigned',
  'unassigned',
  'labeled',
  'unlabeled',
  'milestoned',
  'demilestoned',
  'closed',
  'reopened',
  'renamed',
  'locked',
  'unlocked',
  'pinned',
  'unpinned',
  'referenced',
  'cross-referenced',
  'marked_as_duplicate',
  'unmarked_as_duplicate',
  'review_requested',
  'review_request_removed',
  'transferred'
])

export function mapLinkedPullRequest(value: unknown): LinkedPullRequest | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const source = raw.source as Record<string, unknown> | undefined
  const issue = source?.issue as Record<string, unknown> | undefined
  const pullRequest = issue?.pull_request as Record<string, unknown> | undefined
  if (!issue || !pullRequest) return null
  const number =
    typeof issue.number === 'number' ? issue.number : Number(issue.number)
  if (!Number.isInteger(number) || number <= 0) return null
  const url = text(issue.html_url) || text(pullRequest.html_url)
  if (!url) return null
  const merged =
    typeof pullRequest.merged_at === 'string' && pullRequest.merged_at.length > 0
  const state: LinkedPullRequestState = merged
    ? 'merged'
    : issue.state === 'closed'
      ? 'closed'
      : 'open'
  return {
    number,
    title: text(issue.title) || `PR #${number}`,
    url,
    state
  }
}

export function collectPullRequests(events: IssueEvent[]): LinkedPullRequest[] {
  const byUrl = new Map<string, LinkedPullRequest>()
  for (const event of events) {
    if (event.pullRequest) byUrl.set(event.pullRequest.url, event.pullRequest)
  }
  return [...byUrl.values()].sort((a, b) => b.number - a.number)
}

export function mapIssueEvent(value: unknown): IssueEvent | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const event = text(raw.event)
  if (!event) return null
  const source = raw.source as Record<string, unknown> | undefined
  const sourceIssue = source?.issue as Record<string, unknown> | undefined
  const rawId = typeof raw.id === 'number' ? String(raw.id) : text(raw.id)
  const id =
    rawId ||
    `${event}:${text(raw.created_at)}:${String(
      typeof sourceIssue?.number === 'number'
        ? sourceIssue.number
        : text(sourceIssue?.html_url)
    )}`
  const label = raw.label && typeof raw.label === 'object'
    ? {
        name: text((raw.label as Record<string, unknown>).name),
        tone: labelTone(text((raw.label as Record<string, unknown>).color))
      }
    : null
  const pullRequest = mapLinkedPullRequest(raw)
  const commitId = text(raw.commit_id)
  const referenceUrl = text(sourceIssue?.html_url)
  return {
    id,
    event,
    actor: login(raw.actor) ?? login(raw.user),
    createdAt: timestamp(raw.created_at),
    label: label?.name ? label : null,
    assignee: login(raw.assignee),
    milestone: text((raw.milestone as Record<string, unknown> | undefined)?.title) || null,
    stateReason: typeof raw.state_reason === 'string' ? raw.state_reason : null,
    ...(pullRequest ? { pullRequest } : {}),
    ...(commitId ? { commitId } : {}),
    ...(referenceUrl ? { referenceUrl } : {})
  }
}

async function executable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export async function findGh(): Promise<string> {
  const names = process.platform === 'win32' ? ['gh.exe', 'gh.cmd', 'gh.bat'] : ['gh']
  const common = [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    join(homedir(), '.local', 'bin'),
    join(homedir(), 'bin')
  ]
  if (process.platform === 'win32') {
    common.push(join(process.env.ProgramFiles ?? 'C:\\Program Files', 'GitHub CLI'))
  }
  const dirs = [...(process.env.PATH ?? '').split(delimiter).filter(Boolean), ...common]
  const configured = process.env.GH_PATH?.trim()
  const candidates = configured
    ? [configured, ...names.flatMap((name) => dirs.map((dir) => join(dir, name)))]
    : names.flatMap((name) => dirs.map((dir) => join(dir, name)))
  const seen = new Set<string>()
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) continue
    seen.add(candidate)
    if (await executable(candidate)) return candidate
  }
  return configured || names[0]
}

const viewerPromises = new Map<string, Promise<string | null>>()

export async function fetchViewer(host: string): Promise<string | null> {
  const existing = viewerPromises.get(host)
  if (existing) return existing
  const promise = (async () => {
    try {
      const gh = await findGh()
      const payload = await ghApi(gh, host, 'user')
      if (payload && typeof payload === 'object') {
        const login = (payload as Record<string, unknown>).login
        if (typeof login === 'string' && login) return login
      }
      return null
    } catch {
      return null
    }
  })()
  viewerPromises.set(host, promise)
  const result = await promise
  if (result === null) viewerPromises.delete(host)
  return result
}

async function ghApi(gh: string, host: string, endpoint: string): Promise<unknown> {
  const args = ['api']
  if (host !== 'github.com') args.push('--hostname', host)
  args.push(endpoint)
  const { stdout } = await execute(gh, args, {
    encoding: 'utf8',
    timeout: GH_TIMEOUT_MS,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
    env: {
      ...process.env,
      GH_PAGER: '',
      GH_NO_UPDATE_NOTIFIER: '1',
      NO_COLOR: '1',
      CLICOLOR: '0'
    }
  })
  try {
    return JSON.parse(stdout) as unknown
  } catch {
    throw new Error('GitHub 回傳了非預期的回應。')
  }
}

export type IssueListOptions = {
  filter: IssueFilter
  search: string
  sort: IssueSort
  assignedToMe: boolean
  createdByMe: boolean
  label: string
  assignee: string
  milestone: string
  limit: number
}

// GitHub's issue-search API allows about 30 requests/minute per account. This gate is
// global to the plugin worker (not per workspace) and keeps one search request at a
// time, at least 2 seconds apart.
const SEARCH_MIN_INTERVAL_MS = 2_000
let searchChain: Promise<unknown> = Promise.resolve()
let lastSearchAt = 0

async function runSearch<T>(work: () => Promise<T>): Promise<T> {
  const previous = searchChain
  let release!: () => void
  searchChain = new Promise<void>((resolve) => {
    release = resolve
  })
  await previous
  const wait = Math.max(0, lastSearchAt + SEARCH_MIN_INTERVAL_MS - Date.now())
  if (wait) await new Promise((resolve) => setTimeout(resolve, wait))
  lastSearchAt = Date.now()
  try {
    return await work()
  } finally {
    release()
  }
}

function searchValue(value: string): string {
  return value.replace(/"/g, '\\"')
}

function buildSearchQuery(repo: RepoRef, options: IssueListOptions): string {
  const query = [`repo:${repo.owner}/${repo.name}`, 'is:issue']
  if (options.filter === 'open') query.push('is:open')
  else if (options.filter === 'closed') query.push('is:closed')
  if (options.assignedToMe) query.push('assignee:@me')
  else if (options.assignee) query.push(`assignee:"${searchValue(options.assignee)}"`)
  if (options.createdByMe) query.push('author:@me')
  if (options.label) query.push(`label:"${searchValue(options.label)}"`)
  if (options.milestone) query.push(`milestone:"${searchValue(options.milestone)}"`)
  if (options.search) query.push(options.search.slice(0, 200))
  return query.join(' ')
}

export function issueMatchesFilter(issue: GitHubIssue, filter: IssueFilter): boolean {
  return filter === 'all' || issue.state === filter
}

export async function fetchIssues(
  repo: RepoRef,
  options: IssueListOptions
): Promise<{ issues: GitHubIssue[]; hasMore: boolean; totalCount?: number }> {
  const gh = await findGh()
  const cap = Math.max(1, Math.min(500, Math.floor(options.limit) || 20))
  const perPage = Math.min(100, cap)
  const sort =
    options.sort === 'oldest'
      ? { sort: 'created', order: 'asc' }
      : options.sort === 'updated'
        ? { sort: 'updated', order: 'desc' }
        : options.sort === 'comments'
          ? { sort: 'comments', order: 'desc' }
          : { sort: 'created', order: 'desc' }
  const query = buildSearchQuery(repo, options)
  const issues: GitHubIssue[] = []
  let page = 1
  let totalCount: number | undefined
  let skippedByState = 0
  let hasMore = false

  while (issues.length < cap && page <= 10) {
    const params = new URLSearchParams({
      q: query,
      sort: sort.sort,
      order: sort.order,
      per_page: String(perPage),
      page: String(page)
    })
    const payload = await runSearch(() =>
      ghApi(gh, repo.host, `search/issues?${params.toString()}`)
    )
    if (!payload || typeof payload !== 'object') {
      throw new Error('GitHub 回傳了非預期的搜尋結果。')
    }
    const value = payload as Record<string, unknown>
    if (typeof value.total_count === 'number') totalCount = value.total_count
    const items = value.items
    if (!Array.isArray(items)) throw new Error('GitHub 回傳了非預期的搜尋結果。')

    for (const item of items) {
      const issue = mapIssue(item)
      if (!issue) continue
      if (!issueMatchesFilter(issue, options.filter)) {
        skippedByState += 1
        continue
      }
      if (issues.length >= cap) {
        hasMore = true
        break
      }
      issues.push(issue)
    }

    const fetched = (page - 1) * perPage + items.length
    hasMore = totalCount !== undefined ? fetched < totalCount : items.length >= perPage
    if (!hasMore || issues.length >= cap || items.length < perPage) break
    page++
  }

  if (totalCount !== undefined) {
    totalCount = Math.max(0, totalCount - skippedByState)
  }
  return { issues, hasMore, totalCount }
}

export async function fetchIssueDetail(
  repo: RepoRef,
  number: number,
  commentsLimit = COMMENT_PAGE_SIZE
): Promise<{
  issue: IssueDetail
  comments: IssueComment[]
  commentsHasMore: boolean
  events: IssueEvent[]
  pullRequests: LinkedPullRequest[]
  viewer: string | null
}> {
  const gh = await findGh()
  const viewerPromise = fetchViewer(repo.host)
  const endpoint = `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/issues/${number}`
  const issuePayload = await ghApi(gh, repo.host, endpoint)
  const issue = mapIssueDetail(issuePayload)
  if (!issue) throw new Error('GitHub 回傳了非預期的 Issue。')

  const comments: IssueComment[] = []
  let commentsHasMore = false
  if (issue.comments > 0) {
    const limit = Math.max(COMMENT_PAGE_SIZE, Math.min(200, Math.floor(commentsLimit) || COMMENT_PAGE_SIZE))
    const pages = Math.ceil(limit / COMMENT_PAGE_SIZE)
    for (let page = 1; page <= pages; page++) {
      const payload = await ghApi(
        gh,
        repo.host,
        `${endpoint}/comments?per_page=${COMMENT_PAGE_SIZE}&page=${page}&sort=created&direction=asc`
      )
      if (!Array.isArray(payload)) break
      for (const value of payload) {
        const comment = mapComment(value)
        if (comment) comments.push(comment)
      }
      if (payload.length < COMMENT_PAGE_SIZE) {
        commentsHasMore = false
        break
      }
      commentsHasMore = true
      if (comments.length >= limit) break
    }
  }

  let events: IssueEvent[] = []
  try {
    events = await fetchIssueEvents(repo, number)
  } catch {
    // The conversation is still useful if the events endpoint is unavailable.
  }

  return {
    issue,
    comments,
    commentsHasMore,
    events,
    pullRequests: collectPullRequests(events),
    viewer: await viewerPromise
  }
}

export async function fetchIssueComments(
  repo: RepoRef,
  number: number,
  page: number
): Promise<{ comments: IssueComment[]; hasMore: boolean }> {
  const gh = await findGh()
  const payload = await ghApi(
    gh,
    repo.host,
    `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/issues/${number}/comments?per_page=${COMMENT_PAGE_SIZE}&page=${page}&sort=created&direction=asc`
  )
  if (!Array.isArray(payload)) return { comments: [], hasMore: false }
  const comments: IssueComment[] = []
  for (const value of payload) {
    const comment = mapComment(value)
    if (comment) comments.push(comment)
  }
  return { comments, hasMore: payload.length >= COMMENT_PAGE_SIZE }
}

export type PullRequestMergeInfo = {
  headRefOid: string | null
  mergedAt: number | null
}

const pullRequestMergeInfoCache = new Map<string, PullRequestMergeInfo>()

/**
 * The PR head SHA at merge, used to tell whether a merged worktree has new commits.
 * A merged PR never changes, so successful results are cached for the worker's lifetime.
 */
export async function fetchPullRequestMergeInfo(
  repo: RepoRef,
  number: number
): Promise<PullRequestMergeInfo | null> {
  const key = `${repo.host}/${repo.owner}/${repo.name}#${number}`
  const cached = pullRequestMergeInfoCache.get(key)
  if (cached) return cached
  try {
    const gh = await findGh()
    const payload = await ghApi(
      gh,
      repo.host,
      `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/pulls/${number}`
    )
    if (!payload || typeof payload !== 'object') return null
    const raw = payload as Record<string, unknown>
    const head = raw.head as Record<string, unknown> | undefined
    const headRefOid = typeof head?.sha === 'string' ? head.sha : null
    const mergedAtMs =
      typeof raw.merged_at === 'string' ? Date.parse(raw.merged_at) : Number.NaN
    const info: PullRequestMergeInfo = {
      headRefOid,
      mergedAt: Number.isFinite(mergedAtMs) ? mergedAtMs : null
    }
    if (headRefOid) pullRequestMergeInfoCache.set(key, info)
    return info
  } catch {
    return null
  }
}

export async function fetchIssueEvents(repo: RepoRef, number: number): Promise<IssueEvent[]> {
  const gh = await findGh()
  const payload = await ghApi(
    gh,
    repo.host,
    `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/issues/${number}/timeline?per_page=100`
  )
  if (!Array.isArray(payload)) return []
  const events: IssueEvent[] = []
  for (const value of payload) {
    const event = mapIssueEvent(value)
    if (!event || !VISIBLE_EVENTS.has(event.event)) continue
    if (event.commitId && !event.referenceUrl) {
      event.referenceUrl = `https://${repo.host}/${repo.owner}/${repo.name}/commit/${event.commitId}`
    }
    events.push(event)
  }
  return events
}

export function mapRepoLabel(value: unknown): RepoLabel | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const name = text(raw.name)
  if (!name) return null
  return {
    name,
    description: text(raw.description),
    tone: labelTone(text(raw.color))
  }
}

export function mapRepoMilestone(value: unknown): RepoMilestone | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const number = typeof raw.number === 'number' ? raw.number : Number(raw.number)
  const title = text(raw.title)
  if (!Number.isFinite(number) || !title) return null
  return {
    number,
    title,
    state: raw.state === 'closed' ? 'closed' : 'open'
  }
}

export async function fetchRepoMeta(repo: RepoRef): Promise<RepoMeta> {
  const gh = await findGh()
  const base = `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`
  const labelsPayload = await ghApi(gh, repo.host, `${base}/labels?per_page=100`)
  const milestonesPayload = await ghApi(
    gh,
    repo.host,
    `${base}/milestones?state=all&per_page=100`
  )
  const assigneesPayload = await ghApi(gh, repo.host, `${base}/assignees?per_page=100`)

  const labels: RepoLabel[] = []
  if (Array.isArray(labelsPayload)) {
    const seen = new Set<string>()
    for (const value of labelsPayload) {
      const label = mapRepoLabel(value)
      if (!label || seen.has(label.name)) continue
      seen.add(label.name)
      labels.push(label)
    }
  }

  const milestones: RepoMilestone[] = []
  if (Array.isArray(milestonesPayload)) {
    const seen = new Set<number>()
    for (const value of milestonesPayload) {
      const milestone = mapRepoMilestone(value)
      if (!milestone || seen.has(milestone.number)) continue
      seen.add(milestone.number)
      milestones.push(milestone)
    }
  }

  const assignees: string[] = []
  if (Array.isArray(assigneesPayload)) {
    for (const value of assigneesPayload) {
      const name = login(value)
      if (name && !assignees.includes(name)) assignees.push(name)
    }
  }

  return { labels, milestones, assignees }
}

function repoSelector(repo: RepoRef): string {
  return repo.host === 'github.com'
    ? `${repo.owner}/${repo.name}`
    : `${repo.host}/${repo.owner}/${repo.name}`
}

const WRITE_TIMEOUT_MS = 30_000
const WRITE_MAX_BUFFER = 8 * 1024 * 1024

async function runIssueCommand(repo: RepoRef, args: string[]): Promise<string> {
  const gh = await findGh()
  const { stdout } = await execute(gh, [...args, '-R', repoSelector(repo)], {
    encoding: 'utf8',
    timeout: WRITE_TIMEOUT_MS,
    maxBuffer: WRITE_MAX_BUFFER,
    windowsHide: true,
    env: {
      ...process.env,
      GH_PAGER: '',
      GH_NO_UPDATE_NOTIFIER: '1',
      NO_COLOR: '1',
      CLICOLOR: '0'
    }
  })
  return stdout.trim()
}

async function ghApiWrite(
  gh: string,
  host: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  endpoint: string,
  fields: string[] = []
): Promise<string> {
  const args = ['api', '--method', method]
  if (host !== 'github.com') args.push('--hostname', host)
  args.push(endpoint, ...fields)
  const { stdout } = await execute(gh, args, {
    encoding: 'utf8',
    timeout: WRITE_TIMEOUT_MS,
    maxBuffer: WRITE_MAX_BUFFER,
    windowsHide: true,
    env: {
      ...process.env,
      GH_PAGER: '',
      GH_NO_UPDATE_NOTIFIER: '1',
      NO_COLOR: '1',
      CLICOLOR: '0'
    }
  })
  return stdout
}

export async function commentOnIssue(repo: RepoRef, number: number, body: string): Promise<void> {
  await runIssueCommand(repo, ['issue', 'comment', String(number), '--body', body])
}

function issueCommentEndpoint(repo: RepoRef, commentId: string): string {
  return `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/issues/comments/${encodeURIComponent(commentId)}`
}

export async function updateIssueComment(
  repo: RepoRef,
  commentId: string,
  body: string
): Promise<void> {
  const gh = await findGh()
  await ghApiWrite(gh, repo.host, 'PATCH', issueCommentEndpoint(repo, commentId), [
    '-f',
    `body=${body}`
  ])
}

export async function deleteIssueComment(
  repo: RepoRef,
  commentId: string
): Promise<void> {
  const gh = await findGh()
  await ghApiWrite(gh, repo.host, 'DELETE', issueCommentEndpoint(repo, commentId))
}

export async function updateIssue(
  repo: RepoRef,
  number: number,
  title: string,
  body: string
): Promise<void> {
  await runIssueCommand(repo, [
    'issue',
    'edit',
    String(number),
    '--title',
    title,
    '--body',
    body
  ])
}

export async function setIssueState(
  repo: RepoRef,
  number: number,
  state: 'open' | 'closed',
  reason?: 'completed' | 'not planned'
): Promise<void> {
  if (state === 'closed') {
    const args = ['issue', 'close', String(number)]
    if (reason) args.push('--reason', reason)
    await runIssueCommand(repo, args)
    return
  }
  await runIssueCommand(repo, ['issue', 'reopen', String(number)])
}

export async function setIssueAssigneeMe(
  repo: RepoRef,
  number: number,
  assign: boolean
): Promise<void> {
  await runIssueCommand(repo, [
    'issue',
    'edit',
    String(number),
    assign ? '--add-assignee' : '--remove-assignee',
    '@me'
  ])
}

export async function setIssueLabel(
  repo: RepoRef,
  number: number,
  name: string,
  add: boolean
): Promise<void> {
  const gh = await findGh()
  const base = `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/issues/${number}/labels`
  if (add) {
    await ghApiWrite(gh, repo.host, 'POST', base, ['-f', `labels[]=${name}`])
    return
  }
  await ghApiWrite(gh, repo.host, 'DELETE', `${base}/${encodeURIComponent(name)}`)
}

export async function setIssueMilestone(
  repo: RepoRef,
  number: number,
  milestone: number | null
): Promise<void> {
  const gh = await findGh()
  const endpoint = `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/issues/${number}`
  await ghApiWrite(gh, repo.host, 'PATCH', endpoint, [
    '-F',
    `milestone=${milestone === null ? 'null' : milestone}`
  ])
}

function repoBase(repo: RepoRef): string {
  return `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`
}

function errorOutput(error: unknown): string {
  const value = error as { stderr?: unknown; stdout?: unknown; message?: unknown }
  return [value?.stderr, value?.stdout, value?.message]
    .filter((part): part is string => typeof part === 'string')
    .join('\n')
}

// Labels this worker already created or found, so each is created at most once per run.
const ensuredLabels = new Set<string>()

/** Creates one of the panel's own labels (status, priority, 筆記) with its colour if missing. */
export async function ensureManagedLabel(repo: RepoRef, name: string): Promise<void> {
  const info = managedLabel(name)
  if (!info) return
  const key = `${repo.host}/${repo.owner}/${repo.name}:${name}`
  if (ensuredLabels.has(key)) return
  const gh = await findGh()
  try {
    await ghApiWrite(gh, repo.host, 'POST', `${repoBase(repo)}/labels`, [
      '-f',
      `name=${name}`,
      '-f',
      `color=${info.color}`,
      '-f',
      `description=${info.description}`
    ])
  } catch (error) {
    // 422 already_exists: someone (or an earlier run) made it; keep their colour.
    if (!/already_exists|HTTP 422/i.test(errorOutput(error))) throw error
  }
  ensuredLabels.add(key)
}

export function resetEnsuredLabels(): void {
  ensuredLabels.clear()
}

type IssueLabelState = { labels: IssueLabel[]; state: 'open' | 'closed' }

async function fetchIssueLabelState(repo: RepoRef, number: number): Promise<IssueLabelState> {
  const gh = await findGh()
  const issue = mapIssue(await ghApi(gh, repo.host, `${repoBase(repo)}/issues/${number}`))
  if (!issue) throw new Error('GitHub 回傳了非預期的 Issue。')
  return { labels: issue.labels, state: issue.state }
}

async function applyLabelPlanOnGitHub(
  repo: RepoRef,
  number: number,
  plan: LabelPlan
): Promise<void> {
  const gh = await findGh()
  const base = `${repoBase(repo)}/issues/${number}/labels`
  for (const name of plan.add) await ensureManagedLabel(repo, name)
  if (plan.add.length > 0) {
    await ghApiWrite(
      gh,
      repo.host,
      'POST',
      base,
      plan.add.flatMap((name) => ['-f', `labels[]=${name}`])
    )
  }
  for (const name of plan.remove) {
    try {
      await ghApiWrite(gh, repo.host, 'DELETE', `${base}/${encodeURIComponent(name)}`)
    } catch (error) {
      // Already gone is the state we wanted.
      if (!/HTTP 404/i.test(errorOutput(error))) throw error
    }
  }
}

/** Moves an issue to a status label; 完成 closes it as completed, leaving 完成 reopens it. */
export async function setIssueStatus(
  repo: RepoRef,
  number: number,
  status: TodoStatus
): Promise<IssueLabelState> {
  const current = await fetchIssueLabelState(repo, number)
  const plan = statusLabelPlan(
    current.labels.map((label) => label.name),
    status
  )
  await applyLabelPlanOnGitHub(repo, number, plan)
  const change = stateChangeFor(current.state, status)
  if (change === 'close') await setIssueState(repo, number, 'closed', 'completed')
  else if (change === 'reopen') await setIssueState(repo, number, 'open')
  return {
    labels: applyLabelPlan(current.labels, plan),
    state: change === 'close' ? 'closed' : change === 'reopen' ? 'open' : current.state
  }
}

export async function setIssuePriority(
  repo: RepoRef,
  number: number,
  priority: TodoPriority | null
): Promise<IssueLabelState> {
  const current = await fetchIssueLabelState(repo, number)
  const plan = priorityLabelPlan(
    current.labels.map((label) => label.name),
    priority
  )
  await applyLabelPlanOnGitHub(repo, number, plan)
  return { labels: applyLabelPlan(current.labels, plan), state: current.state }
}

/** Creates an issue (a note carries the 筆記 label) and returns it as the list shows it. */
export async function createIssue(
  repo: RepoRef,
  title: string,
  labels: string[]
): Promise<GitHubIssue> {
  for (const name of labels) await ensureManagedLabel(repo, name)
  const gh = await findGh()
  const stdout = await ghApiWrite(gh, repo.host, 'POST', `${repoBase(repo)}/issues`, [
    '-f',
    `title=${title}`,
    ...labels.flatMap((name) => ['-f', `labels[]=${name}`])
  ])
  let payload: unknown
  try {
    payload = JSON.parse(stdout) as unknown
  } catch {
    throw new Error('GitHub 回傳了非預期的回應。')
  }
  const issue = mapIssue(payload)
  if (!issue) throw new Error('GitHub 回傳了非預期的 Issue。')
  return issue
}

function firstLine(value: string): string {
  const line = value
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find(Boolean)
  return line ? line.replace(/^gh:\s*/i, '').slice(0, 300) : ''
}

export function problemForGhError(error: unknown): IssuesProblem {
  const value = error as {
    code?: unknown
    stderr?: unknown
    stdout?: unknown
    message?: unknown
    killed?: unknown
    signal?: unknown
  }
  const output = [value?.stderr, value?.stdout, value?.message]
    .filter((part): part is string => typeof part === 'string')
    .join('\n')
    .trim()

  if (value?.code === 'ENOENT') {
    return {
      code: 'gh_not_found',
      message: '尚未安裝 GitHub CLI（gh），或 Orca 找不到它。',
      next: '請到 cli.github.com 安裝，然後重新整理。'
    }
  }
  if (value?.killed === true && value?.signal === 'SIGTERM') {
    return {
      code: 'github_timeout',
      message: 'GitHub 回應太久。',
      next: '請檢查網路連線後再試一次。'
    }
  }
  if (/not logged in|gh auth login|requires authentication|HTTP 401|bad credentials/i.test(output)) {
    return {
      code: 'gh_auth',
      message: 'GitHub CLI 尚未登入。',
      next: '請在終端機執行 gh auth login，然後重新整理。'
    }
  }
  if (/HTTP 404|not found/i.test(output)) {
    return {
      code: 'repo_not_found',
      message: '找不到這個儲存庫，或這個 GitHub 帳號沒有權限查看。',
      next: '請用 gh auth status 檢查儲存庫與帳號。'
    }
  }
  if (/rate limit|secondary rate|abuse detection|HTTP 429/i.test(output)) {
    return {
      code: 'rate_limited',
      message: 'GitHub 目前限制了請求頻率。',
      next: '請等幾分鐘後再重新整理。'
    }
  }
  if (
    /error connecting|dial tcp|ENOTFOUND|ECONNRESET|ETIMEDOUT|getaddrinfo|no such host|network is unreachable|TLS handshake/i.test(
      output
    )
  ) {
    return {
      code: 'network',
      message: '無法連上 GitHub。',
      next: '請檢查網路連線後再試一次。'
    }
  }
  return {
    code: 'github_error',
    message: firstLine(output) || 'GitHub 回傳了錯誤。',
    next: '請執行 gh auth status 後再試一次。'
  }
}
