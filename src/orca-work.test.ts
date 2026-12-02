import { assert, test } from 'orca/testing'
import {
  buildAgentLaunchArgs,
  buildStartWorkArgs,
  computeWorktreeMerged,
  issuePrompt,
  parseLinkedAgents,
  parseStartWorkResult,
  parseWorktreePullRequests,
  type StartWorkOptions
} from './orca-work'

const issue = {
  number: 42,
  title: 'Sidebar panel flickers when switching workspaces',
  body: 'The panel flashes an empty state.',
  url: 'https://github.com/acme/web-app/issues/42',
  labels: ['bug', 'ui'],
  milestone: 'Next release'
}

const base: StartWorkOptions = {
  repo: { host: 'github.com', owner: 'acme', name: 'web-app' },
  repoId: '6f09026b-ca36-4e8f-aa8c-50405490162a',
  repoPath: '/Users/me/web-app',
  issue,
  name: ' issue-42-flicker ',
  baseBranch: 'main',
  agent: 'opencode2'
}

test('builds an issue-linked worktree command', () => {
  const args = buildStartWorkArgs(base)
  assert.deepEqual(args.slice(0, 6), [
    'worktree',
    'create',
    '--repo',
    'id:6f09026b-ca36-4e8f-aa8c-50405490162a',
    '--name',
    'issue-42-flicker'
  ])
  assert.ok(args.includes('--issue'))
  assert.equal(args[args.indexOf('--issue') + 1], '42')
  assert.equal(args[args.indexOf('--base-branch') + 1], 'main')
  assert.equal(args.includes('--agent'), false)
  assert.equal(args.includes('--prompt'), false)
  assert.ok(args.includes('--no-parent'))
  assert.equal(args[args.length - 1], '--json')
})

test('builds a separate agent launch for the new worktree', () => {
  const args = buildAgentLaunchArgs(base, '/Users/me/web-app-issue-42')
  assert.deepEqual(args.slice(0, 4), ['agent', 'launch', '--agent', 'opencode2'])
  assert.equal(args[args.indexOf('--worktree') + 1], 'path:/Users/me/web-app-issue-42')
  assert.equal(args[args.indexOf('--prompt') + 1], issuePrompt(base.repo, issue))
  assert.equal(args[args.length - 1], '--json')
})

test('uses the project selector when Orca reports a GitHub project id', () => {
  const args = buildStartWorkArgs({ ...base, repoId: 'github:acme/web-app' })
  assert.deepEqual(args.slice(0, 4), ['worktree', 'create', '--project', 'github:acme/web-app'])
})

test('falls back to the repo path without a repo id', () => {
  const args = buildStartWorkArgs({
    ...base,
    repoId: null,
    agent: undefined
  })
  assert.deepEqual(args.slice(0, 4), ['worktree', 'create', '--repo', 'path:/Users/me/web-app'])
  assert.equal(args.includes('--agent'), false)
  assert.equal(args.includes('--prompt'), false)
})

test('includes issue context in the agent prompt', () => {
  const prompt = issuePrompt(base.repo, issue)
  assert.match(prompt, /Work on GitHub issue #42/)
  assert.match(prompt, /Repository: acme\/web-app/)
  assert.match(prompt, /Labels: bug, ui/)
  assert.match(prompt, /Milestone: Next release/)
  assert.match(prompt, /The panel flashes an empty state\./)
  assert.match(prompt, /gh issue view 42 -R acme\/web-app --comments/)
  assert.match(prompt, /summarize what was the issue and what changed/)
})

test('uses edited task text instead of the issue body', () => {
  const prompt = issuePrompt(base.repo, issue, 'Custom task text')
  assert.match(prompt, /Custom task text/)
  assert.equal(prompt.includes('The panel flashes an empty state.'), false)
  assert.match(prompt, /Work on GitHub issue #42/)
  assert.match(prompt, /Repository: acme\/web-app/)
  assert.match(prompt, /gh issue view 42 -R acme\/web-app --comments/)
})

test('uses configured closing instructions', () => {
  const prompt = issuePrompt(base.repo, issue, undefined, 'Custom closing')
  assert.match(prompt, /Custom closing/)
  assert.equal(prompt.includes('Implement the fix'), false)
})

test('parses linked agent states from the Orca CLI', () => {
  const agents = parseLinkedAgents(
    JSON.stringify({
      ok: true,
      result: {
        agents: [
          {
            worktreeId: 'repo-1::/tmp/issue-42',
            agent: 'opencode2',
            state: 'done',
            title: 'Old work',
            updatedAt: 10
          },
          {
            worktreeId: 'repo-1::/tmp/issue-42',
            agent: 'claude',
            state: 'waiting',
            title: 'Needs approval',
            updatedAt: 20
          },
          {
            worktreeId: 'repo-1::/tmp/issue-42',
            agent: 'codex',
            state: 'working',
            title: 'Editing files',
            updatedAt: 30
          },
          {
            worktreeId: 'repo-1::/tmp/other',
            agent: 'codex',
            state: 'not-a-state'
          }
        ]
      }
    })
  )
  const linked = agents.get('repo-1::/tmp/issue-42')
  assert.equal(linked?.length, 3)
  assert.equal(linked?.[0]?.state, 'waiting')
  assert.equal(linked?.[0]?.kind, 'claude')
  assert.equal(linked?.[1]?.state, 'working')
  assert.equal(linked?.[1]?.title, 'Editing files')
  assert.equal(linked?.[2]?.state, 'done')
  assert.equal(agents.has('repo-1::/tmp/other'), false)
})

test('parses linked pull requests from worktree ps', () => {
  const requests = parseWorktreePullRequests(
    JSON.stringify({
      ok: true,
      result: {
        worktrees: [
          {
            worktreeId: 'repo-1::/tmp/issue-42',
            linkedPR: {
              number: 229,
              state: 'merged',
              title: 'Add time scrubber',
              url: 'https://github.com/acme/web-app/pull/229'
            }
          },
          {
            worktreeId: 'repo-1::/tmp/issue-31',
            linkedPR: {
              number: 31,
              state: 'open',
              title: '',
              url: 'https://github.com/acme/web-app/pull/31'
            }
          },
          {
            worktreeId: 'repo-1::/tmp/no-pr',
            linkedPR: null
          }
        ]
      }
    })
  )
  assert.equal(requests.get('repo-1::/tmp/issue-42')?.state, 'merged')
  assert.equal(requests.get('repo-1::/tmp/issue-42')?.number, 229)
  assert.equal(requests.get('repo-1::/tmp/issue-31')?.title, 'Pull request #31')
  assert.equal(requests.has('repo-1::/tmp/no-pr'), false)
})

test('only marks a worktree merged when nothing happened after the PR merge', () => {
  const pullRequest = {
    number: 229,
    title: 'Add time scrubber',
    url: 'https://github.com/acme/web-app/pull/229',
    state: 'merged' as const
  }
  const mergeInfo = { headRefOid: 'abc123', mergedAt: 1 }
  const clean = {
    pullRequest,
    agents: [{ kind: 'opencode2', state: 'done' as const, title: null, updatedAt: 1 }],
    changedFiles: 0,
    head: 'abc123',
    mergeInfo
  }
  assert.equal(computeWorktreeMerged(clean), true)
  assert.equal(
    computeWorktreeMerged({
      ...clean,
      agents: [
        { kind: 'opencode2', state: 'working' as const, title: null, updatedAt: 2 }
      ]
    }),
    false
  )
  assert.equal(computeWorktreeMerged({ ...clean, changedFiles: 2 }), false)
  assert.equal(computeWorktreeMerged({ ...clean, head: 'def456' }), false)
  assert.equal(
    computeWorktreeMerged({ ...clean, pullRequest: { ...pullRequest, state: 'open' } }),
    false
  )
  assert.equal(
    computeWorktreeMerged({ ...clean, mergeInfo: { headRefOid: null, mergedAt: null } }),
    false
  )
})

test('parses worktree results from the Orca CLI', () => {
  const nested = parseStartWorkResult(
    JSON.stringify({
      ok: true,
      result: {
        worktree: {
          id: 'repo-1::/tmp/issue-42',
          path: '/tmp/issue-42',
          branch: 'refs/heads/issue/42-flicker',
          identity: { key: 'wt2:local:abc' }
        }
      }
    })
  )
  assert.equal(nested.created, true)
  assert.equal(nested.worktree?.path, '/tmp/issue-42')
  assert.equal(nested.worktree?.branch, 'issue/42-flicker')
  assert.equal(nested.worktree?.workspaceId, 'identity:wt2:local:abc')

  const flat = parseStartWorkResult(
    JSON.stringify({ path: '/tmp/issue-42', displayName: 'issue-42-flicker' })
  )
  assert.equal(flat.created, true)
  assert.equal(flat.worktree?.path, '/tmp/issue-42')
  assert.equal(flat.worktree?.branch, 'issue-42-flicker')
})

test('turns a refused worktree create into a problem', () => {
  const parsed = parseStartWorkResult(
    JSON.stringify({ ok: false, error: { message: 'Repository has no commits' } })
  )
  assert.equal(parsed.created, undefined)
  assert.equal(parsed.problem?.code, 'work_start_failed')
  assert.equal(parsed.problem?.message, 'Repository has no commits')
  assert.match(String(parsed.problem?.next), /worktree logs/)

  const missingRef = parseStartWorkResult(
    JSON.stringify({ ok: false, error: { message: 'fatal: invalid reference: main' } })
  )
  assert.match(String(missingRef.problem?.next), /no commits|base branch/)
})
