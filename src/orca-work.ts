import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  fetchPullRequestMergeInfo,
  type PullRequestMergeInfo,
  type WorkspaceInfo
} from './github'
import type {
  InstalledAgent,
  IssueActionResult,
  IssuesProblem,
  LinkedAgent,
  LinkedAgentState,
  LinkedPullRequest,
  LinkedWorkspace,
  LinkedWorkspaceState,
  LinkedWorkspacesResponse,
  RepoRef,
  StartWorkIssue,
  StartWorkResponse
} from './protocol'
import { issuePrompt } from './prompt'

export { issuePrompt } from './prompt'

const execute = promisify(execFile)

async function executable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

async function findOrcaCli(): Promise<string> {
  const configured = process.env.ORCA_CLI_COMMAND?.trim()
  const candidates = [
    ...(configured ? [configured] : []),
    '/Applications/Orca.app/Contents/Resources/bin/orca',
    join(homedir(), '.local/bin/orca'),
    join(homedir(), '.config/orca/cli/bin/orca')
  ]
  for (const candidate of candidates) {
    if (await executable(candidate)) return candidate
  }
  return process.platform === 'win32' ? 'orca.exe' : 'orca'
}

function cliErrorText(error: unknown): string {
  const value = error as {
    stderr?: unknown
    stdout?: unknown
    message?: unknown
  }
  const parts = [value?.stdout, value?.stderr].filter(
    (part): part is string => typeof part === 'string' && part.trim().length > 0
  )
  for (const part of parts) {
    try {
      const parsed = JSON.parse(part) as Record<string, unknown>
      const nested = parsed.error as Record<string, unknown> | undefined
      if (typeof nested?.message === 'string' && nested.message.trim()) {
        return nested.message.trim()
      }
      if (typeof parsed.message === 'string' && parsed.message.trim()) {
        return parsed.message.trim()
      }
    } catch {
      // Not JSON; fall through to the first line.
    }
  }
  const output = [...parts, typeof value?.message === 'string' ? value.message : '']
    .filter(Boolean)
    .join('\n')
    .trim()
  return output.split(/\r?\n/).map((part) => part.trim()).find(Boolean) ?? ''
}

function nextStepFor(message: string): string {
  if (/confirm the launch outcome|launch outcome|operation.*unknown/i.test(message)) {
    return 'The agent may have started. Check Orca’s agent tabs before launching it again; if it is not there, launch it from the new workspace.'
  }
  if (/invalid reference|unknown revision|not a valid object name|bad revision/i.test(message)) {
    return 'The repository may have no commits yet, or the base branch does not exist. Commit something or choose an existing base branch.'
  }
  if (/agent.*(not found|unknown|unavailable)|unknown agent/i.test(message)) {
    return 'Install that agent in Orca or choose another agent.'
  }
  if (/already exists|already checked out/i.test(message)) {
    return 'Choose a different workspace name or base branch.'
  }
  return 'Check the Orca worktree logs and try again.'
}

function cliProblem(
  error: unknown,
  fallback: string,
  code = 'work_start_failed'
): IssuesProblem {
  const value = error as { code?: unknown }
  if (value?.code === 'ENOENT') {
    return {
      code: 'orca_cli_missing',
      message: 'Orca CLI was not found.',
      next: 'Open Orca normally and try again.'
    }
  }
  const message = cliErrorText(error) || fallback
  return {
    code,
    message,
    next: nextStepFor(message)
  }
}

export async function listInstalledAgents(): Promise<{
  agents?: InstalledAgent[]
  problem?: IssuesProblem
}> {
  try {
    const cli = await findOrcaCli()
    const { stdout } = await execute(cli, ['agent', 'installed', '--json'], {
      encoding: 'utf8',
      timeout: 20_000,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
      env: process.env
    })
    const parsed = JSON.parse(stdout) as Record<string, unknown>
    const result = (parsed.result ?? parsed) as Record<string, unknown>
    const records = Array.isArray(result.agents) ? result.agents : []
    const agents: InstalledAgent[] = []
    for (const value of records) {
      if (!value || typeof value !== 'object') continue
      const raw = value as Record<string, unknown>
      if (typeof raw.id !== 'string' || typeof raw.name !== 'string') continue
      agents.push({
        id: raw.id,
        name: raw.name,
        default: raw.default === true
      })
    }
    return { agents }
  } catch (error) {
    return { problem: cliProblem(error, 'Could not list installed agents.') }
  }
}

export type StartWorkOptions = {
  repo: RepoRef
  repoId?: string | null
  repoPath: string
  issue: StartWorkIssue
  name: string
  baseBranch?: string
  agent?: string
  promptBody?: string
  promptClosing?: string
}

export function buildStartWorkArgs(options: StartWorkOptions): string[] {
  const args = ['worktree', 'create']

  if (options.repoId?.startsWith('github:')) {
    args.push('--project', options.repoId)
  } else if (options.repoId && !options.repoId.startsWith('repo:')) {
    args.push('--repo', `id:${options.repoId}`)
  } else {
    args.push('--repo', `path:${options.repoPath}`)
  }

  args.push('--name', options.name.trim(), '--issue', String(options.issue.number))
  if (options.baseBranch?.trim()) args.push('--base-branch', options.baseBranch.trim())
  args.push('--no-parent')
  args.push('--json')
  return args
}

export function buildAgentLaunchArgs(
  options: StartWorkOptions,
  worktreePath: string,
  prompt = issuePrompt(
    options.repo,
    options.issue,
    options.promptBody,
    options.promptClosing
  )
): string[] {
  const args = [
    'agent',
    'launch',
    '--agent',
    String(options.agent),
    '--worktree',
    `path:${worktreePath}`,
    '--prompt',
    prompt
  ]
  args.push('--json')
  return args
}

export function parseStartWorkResult(stdout: string): StartWorkResponse {
  let parsed: Record<string, unknown> | null = null
  try {
    parsed = JSON.parse(stdout) as Record<string, unknown>
  } catch {
    parsed = null
  }
  if (!parsed) {
    return {
      problem: {
        code: 'work_start_failed',
        message: 'Orca did not return a worktree result.',
        next: 'Check the Orca worktree logs and try again.'
      }
    }
  }
  if (parsed.ok === false) {
    const error = parsed.error as Record<string, unknown> | undefined
    const message =
      typeof error?.message === 'string' ? error.message : 'Could not create the worktree.'
    return {
      problem: {
        code: 'work_start_failed',
        message,
        next: nextStepFor(message)
      }
    }
  }

  const result = (parsed?.result ?? parsed) as Record<string, unknown> | null
  const candidate = (result?.worktree ?? result) as Record<string, unknown> | null
  const rawBranch =
    typeof candidate?.branch === 'string'
      ? candidate.branch
      : typeof candidate?.displayName === 'string'
        ? candidate.displayName
        : undefined
  const identity = candidate?.identity as Record<string, unknown> | undefined
  const identityKey = typeof identity?.key === 'string' ? identity.key : undefined
  return {
    created: true,
    worktree: {
      id: typeof candidate?.id === 'string' ? candidate.id : undefined,
      path: typeof candidate?.path === 'string' ? candidate.path : undefined,
      branch: rawBranch?.replace(/^refs\/heads\//, ''),
      workspaceId: identityKey
        ? identityKey.startsWith('identity:')
          ? identityKey
          : `identity:${identityKey}`
        : undefined
    }
  }
}

async function launchAgent(
  cli: string,
  options: StartWorkOptions,
  worktreePath: string,
  prompt: string
): Promise<IssuesProblem | null> {
  try {
    const { stdout } = await execute(cli, buildAgentLaunchArgs(options, worktreePath, prompt), {
      encoding: 'utf8',
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      env: process.env
    })
    let parsed: Record<string, unknown> | null = null
    try {
      parsed = JSON.parse(stdout) as Record<string, unknown>
    } catch {
      parsed = null
    }
    if (parsed?.ok === false) {
      const error = parsed.error as Record<string, unknown> | undefined
      const message =
        typeof error?.message === 'string' ? error.message : 'Could not start the agent.'
      return {
        code: 'agent_launch_failed',
        message,
        next: nextStepFor(message)
      }
    }
    return null
  } catch (error) {
    const message = cliErrorText(error) || 'Could not start the agent.'
    return {
      code: 'agent_launch_failed',
      message,
      next: nextStepFor(message)
    }
  }
}

export async function startWork(options: StartWorkOptions): Promise<StartWorkResponse> {
  const name = options.name.trim()
  if (!name) {
    return {
      problem: {
        code: 'invalid_workspace_name',
        message: 'Enter a workspace name.',
        next: 'Use letters, numbers, dashes or underscores.'
      }
    }
  }

  const prompt = issuePrompt(
    options.repo,
    options.issue,
    options.promptBody,
    options.promptClosing
  )

  try {
    const cli = await findOrcaCli()
    const { stdout } = await execute(cli, buildStartWorkArgs(options), {
      encoding: 'utf8',
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      env: process.env
    })
    const created = parseStartWorkResult(stdout)
    if (created.problem || !created.created) return created
    const withPrompt = { ...created, prompt }
    if (!options.agent || options.agent === 'none') return withPrompt

    const worktreePath = created.worktree?.path
    if (!worktreePath) {
      return {
        ...withPrompt,
        agentProblem: {
          code: 'worktree_path_missing',
          message: 'The worktree was created, but Orca did not report its path.',
          next: 'Open the new workspace in Orca and launch the agent there.'
        }
      }
    }

    const agentProblem = await launchAgent(cli, options, worktreePath, prompt)
    return agentProblem ? { ...withPrompt, agentProblem } : withPrompt
  } catch (error) {
    return { problem: cliProblem(error, 'Could not create the worktree.') }
  }
}

function linkedIssueNumber(value: Record<string, unknown>): number | null {
  if (
    typeof value.linkedIssue === 'number' &&
    Number.isInteger(value.linkedIssue) &&
    value.linkedIssue > 0
  ) {
    return value.linkedIssue
  }
  if (!Array.isArray(value.linkedItems)) return null
  for (const item of value.linkedItems) {
    if (!item || typeof item !== 'object') continue
    const linked = item as Record<string, unknown>
    if (
      linked.provider === 'github' &&
      linked.type === 'issue' &&
      typeof linked.number === 'number' &&
      Number.isInteger(linked.number) &&
      linked.number > 0
    ) {
      return linked.number
    }
  }
  return null
}

function workspaceState(value: unknown): LinkedWorkspaceState {
  switch (value) {
    case 'working':
      return 'working'
    case 'permission':
      return 'needs-input'
    case 'done':
      return 'done'
    case 'active':
      return 'active'
    case 'inactive':
      return 'inactive'
    default:
      return 'unknown'
  }
}

async function countChangedFiles(path: string): Promise<number | null> {
  try {
    const { stdout } = await execute(
      'git',
      ['-C', path, 'status', '--porcelain', '--untracked-files=normal'],
      {
        encoding: 'utf8',
        timeout: 15_000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        env: process.env
      }
    )
    return stdout.split(/\r?\n/).filter((line: string) => line.trim().length > 0).length
  } catch {
    return null
  }
}

function isLinkedAgentState(value: unknown): value is LinkedAgentState {
  return value === 'working' || value === 'blocked' || value === 'waiting' || value === 'done'
}

function linkedAgentRank(state: LinkedAgentState): number {
  switch (state) {
    case 'blocked':
    case 'waiting':
      return 4
    case 'working':
      return 3
    case 'done':
      return 1
  }
}

export function parseLinkedAgents(stdout: string): Map<string, LinkedAgent[]> {
  const agents = new Map<string, LinkedAgent[]>()
  const parsed = JSON.parse(stdout) as Record<string, unknown>
  const result = (parsed.result ?? parsed) as Record<string, unknown>
  const records = Array.isArray(result.agents)
    ? result.agents.filter(
        (record): record is Record<string, unknown> =>
          Boolean(record) && typeof record === 'object'
      )
    : []
  for (const record of records) {
    const worktreeId = typeof record.worktreeId === 'string' ? record.worktreeId : ''
    if (!worktreeId || !isLinkedAgentState(record.state)) continue
    const agent: LinkedAgent = {
      kind:
        typeof record.agent === 'string' && record.agent.trim()
          ? record.agent.trim()
          : null,
      state: record.state,
      title:
        typeof record.title === 'string' && record.title.trim()
          ? record.title.trim()
          : null,
      updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : null
    }
    const list = agents.get(worktreeId) ?? []
    list.push(agent)
    agents.set(worktreeId, list)
  }
  for (const list of agents.values()) {
    list.sort(
      (a, b) =>
        linkedAgentRank(b.state) - linkedAgentRank(a.state) ||
        (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
    )
  }
  return agents
}

function isLinkedPullRequestState(
  value: unknown
): value is LinkedPullRequest['state'] {
  return value === 'open' || value === 'closed' || value === 'merged'
}

export function parseWorktreePullRequests(
  stdout: string
): Map<string, LinkedPullRequest> {
  const requests = new Map<string, LinkedPullRequest>()
  const parsed = JSON.parse(stdout) as Record<string, unknown>
  const result = (parsed.result ?? parsed) as Record<string, unknown>
  const rows = Array.isArray(result.worktrees)
    ? result.worktrees.filter(
        (row): row is Record<string, unknown> =>
          Boolean(row) && typeof row === 'object'
      )
    : []
  for (const row of rows) {
    const worktreeId = typeof row.worktreeId === 'string' ? row.worktreeId : ''
    const raw = row.linkedPR
    if (!worktreeId || !raw || typeof raw !== 'object') continue
    const pr = raw as Record<string, unknown>
    const number = typeof pr.number === 'number' ? pr.number : Number(pr.number)
    const url = typeof pr.url === 'string' ? pr.url : ''
    if (!Number.isInteger(number) || number <= 0 || !url || !isLinkedPullRequestState(pr.state)) {
      continue
    }
    const title =
      typeof pr.title === 'string' && pr.title.trim()
        ? pr.title.trim()
        : `Pull request #${number}`
    requests.set(worktreeId, {
      number,
      title,
      url,
      state: pr.state
    })
  }
  return requests
}

export function computeWorktreeMerged({
  pullRequest,
  agents,
  changedFiles,
  head,
  mergeInfo
}: {
  pullRequest?: LinkedPullRequest | null
  agents?: LinkedAgent[] | null
  changedFiles?: number | null
  head?: string | null
  mergeInfo?: PullRequestMergeInfo | null
}): boolean {
  if (!pullRequest || pullRequest.state !== 'merged') return false
  if (
    agents?.some(
      (agent) =>
        agent.state === 'working' ||
        agent.state === 'blocked' ||
        agent.state === 'waiting'
    )
  ) {
    return false
  }
  if (typeof changedFiles === 'number' && changedFiles > 0) return false
  if (!head || !mergeInfo?.headRefOid || mergeInfo.headRefOid !== head) return false
  return true
}

export async function listLinkedWorkspaces(
  orca: OrcaWorkerApi,
  workspace: WorkspaceInfo,
  repo: RepoRef | null = null
): Promise<LinkedWorkspacesResponse> {
  try {
    const cli = await findOrcaCli()
    const [worktreeList, agentList, worktreePs] = await Promise.all([
      execute(cli, ['worktree', 'list', '--json'], {
        encoding: 'utf8',
        timeout: 30_000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        env: process.env
      }),
      execute(cli, ['agent', 'list', '--json'], {
        encoding: 'utf8',
        timeout: 30_000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        env: process.env
      }).catch(() => null),
      execute(cli, ['worktree', 'ps', '--limit', '500', '--json'], {
        encoding: 'utf8',
        timeout: 30_000,
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
        env: process.env
      }).catch(() => null)
    ])
    const { stdout } = worktreeList
    const parsed = JSON.parse(stdout) as Record<string, unknown>
    const result = (parsed.result ?? parsed) as Record<string, unknown>
    const records = Array.isArray(result.worktrees)
      ? result.worktrees.filter(
          (record): record is Record<string, unknown> =>
            Boolean(record) && typeof record === 'object'
        )
      : []
    const agentsByWorktree = new Map<string, LinkedAgent[]>()
    if (agentList) {
      try {
        for (const [worktreeId, agents] of parseLinkedAgents(agentList.stdout)) {
          agentsByWorktree.set(worktreeId, agents)
        }
      } catch {
        // Agent state is optional; linked workspaces still open without it.
      }
    }
    const pullRequestsByWorktree = new Map<string, LinkedPullRequest>()
    if (worktreePs) {
      try {
        for (const [worktreeId, request] of parseWorktreePullRequests(
          worktreePs.stdout
        )) {
          pullRequestsByWorktree.set(worktreeId, request)
        }
      } catch {
        // PR state is optional; keep the existing agent and workspace status.
      }
    }
    const heads = new Map<string, string>()

    let repoId = workspace.projectId ?? null
    if (!repoId && workspace.path) {
      const current = records.find((record) => record.path === workspace.path)
      if (current && typeof current.repoId === 'string') repoId = current.repoId
    }
    const matching = records.filter((record) => {
      if (record.isArchived === true) return false
      if (repoId) return record.repoId === repoId || record.projectId === repoId
      return workspace.path ? record.path === workspace.path : false
    })

    const statuses = new Map<string, unknown>()
    try {
      const listed = await orca.host.call('workspace.list', { includeStatus: true })
      for (const row of listed.workspaces) {
        statuses.set(`${row.hostId ?? ''}\0${row.path}`, row.status?.state)
        statuses.set(row.path, row.status?.state)
      }
    } catch {
      // Links still work when the host cannot provide live status.
    }

    const linked: LinkedWorkspace[] = []
    for (const record of matching) {
      const issueNumber = linkedIssueNumber(record)
      if (!issueNumber || typeof record.path !== 'string') continue
      const hostId = typeof record.hostId === 'string' ? record.hostId : ''
      const state = statuses.get(`${hostId}\0${record.path}`) ?? statuses.get(record.path)
      const branch =
        typeof record.branch === 'string'
          ? record.branch.replace(/^refs\/heads\//, '')
          : null
      const name =
        typeof record.displayName === 'string' && record.displayName.trim()
          ? record.displayName
          : branch ?? `Issue #${issueNumber}`
      const worktreeId =
        typeof record.id === 'string'
          ? record.id
          : `${String(record.repoId ?? '')}::${record.path}`
      const head = typeof record.head === 'string' ? record.head : null
      if (head) heads.set(worktreeId, head)
      const agents = agentsByWorktree.get(worktreeId) ?? []
      const pullRequest = pullRequestsByWorktree.get(worktreeId)
      linked.push({
        issueNumber,
        worktreeId,
        name,
        branch,
        path: record.path,
        hostId,
        state: workspaceState(state),
        lastActivityAt:
          typeof record.lastActivityAt === 'number' ? record.lastActivityAt : null,
        ...(agents.length > 0 ? { agents } : {}),
        ...(pullRequest ? { pullRequest } : {})
      })
    }

    await Promise.all(
      linked.map(async (workspace) => {
        if (
          !workspace.hostId ||
          workspace.hostId === 'local'
        ) {
          workspace.changedFiles = await countChangedFiles(workspace.path)
        }
        const pullRequest = workspace.pullRequest
        if (!repo || !pullRequest || pullRequest.state !== 'merged') return
        const activeAgent = workspace.agents?.some(
          (agent) =>
            agent.state === 'working' ||
            agent.state === 'blocked' ||
            agent.state === 'waiting'
        )
        if (activeAgent) return
        if (typeof workspace.changedFiles === 'number' && workspace.changedFiles > 0) {
          return
        }
        const head = heads.get(workspace.worktreeId)
        if (!head) return
        const mergeInfo = await fetchPullRequestMergeInfo(repo, pullRequest.number)
        if (
          !computeWorktreeMerged({
            pullRequest,
            agents: workspace.agents,
            changedFiles: workspace.changedFiles,
            head,
            mergeInfo
          })
        ) {
          return
        }
        workspace.pullRequest = {
          ...pullRequest,
          headRefOid: mergeInfo?.headRefOid ?? null,
          mergedAt: mergeInfo?.mergedAt ?? null
        }
        workspace.merged = true
      })
    )
    linked.sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))
    return { workspaces: linked }
  } catch (error) {
    return {
      problem: cliProblem(error, 'Could not read Orca workspaces.', 'workspaces_failed')
    }
  }
}

export async function countNeedsInputWorkspaces(orca: OrcaWorkerApi): Promise<number> {
  try {
    const cli = await findOrcaCli()
    const { stdout } = await execute(cli, ['worktree', 'list', '--json'], {
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      env: process.env
    })
    const parsed = JSON.parse(stdout) as Record<string, unknown>
    const result = (parsed.result ?? parsed) as Record<string, unknown>
    const records = Array.isArray(result.worktrees)
      ? result.worktrees.filter(
          (record): record is Record<string, unknown> =>
            Boolean(record) && typeof record === 'object'
        )
      : []

    const statuses = new Map<string, unknown>()
    try {
      const listed = await orca.host.call('workspace.list', { includeStatus: true })
      for (const row of listed.workspaces) {
        statuses.set(`${row.hostId ?? ''}\0${row.path}`, row.status?.state)
        statuses.set(row.path, row.status?.state)
      }
    } catch {
      return 0
    }

    let count = 0
    for (const record of records) {
      if (record.isArchived === true) continue
      if (!linkedIssueNumber(record)) continue
      if (typeof record.path !== 'string') continue
      const hostId = typeof record.hostId === 'string' ? record.hostId : ''
      const state = statuses.get(`${hostId}\0${record.path}`) ?? statuses.get(record.path)
      if (state === 'permission') count += 1
    }
    return count
  } catch {
    return 0
  }
}

export async function openWorktree(path: string): Promise<IssueActionResult> {
  if (!path.trim()) {
    return {
      problem: {
        code: 'invalid_action',
        message: 'Choose a workspace to open.',
        next: 'Refresh the issue and try again.'
      }
    }
  }
  try {
    const cli = await findOrcaCli()
    await execute(cli, ['worktree', 'activate', '--worktree', `path:${path}`, '--json'], {
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
      env: process.env
    })
    return { ok: true }
  } catch (error) {
    return {
      problem: cliProblem(error, 'Could not open the workspace.', 'workspace_open_failed')
    }
  }
}
