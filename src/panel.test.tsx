import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import { sampleComment, sampleDetail, sampleEvent, sampleMeta, sampleSnapshot } from './test-data'
import type { IssuesResponse } from './protocol'

const workspace = {
  workspaceId: 'w1',
  branch: 'main',
  displayName: 'main',
  terminals: []
}

function makeHost(answer: IssuesResponse) {
  return mockHost({
    results: { 'workspace.readContext': workspace },
    requests: {
      'issues.list': answer,
      'workspaces.linked': { workspaces: [] }
    }
  })
}

function detailHost(
  extra: Record<string, unknown> = {},
  settings: Record<string, string | number | boolean | null> = {}
) {
  return mockHost({
    settings,
    results: { 'workspace.readContext': workspace },
    requests: {
      'issues.list': { snapshot: sampleSnapshot() },
      'issues.detail': { detail: sampleDetail() },
      'issues.repoMeta': { meta: sampleMeta },
      'branches.list': { branches: ['main', 'feature'], current: 'main' },
      'workspaces.linked': { workspaces: [] },
      'agents.installed': { agents: [] },
      ...extra
    }
  })
}

test('shows the focused repo and its issues', async () => {
  const view = await mount(panel, { host: makeHost({ snapshot: sampleSnapshot() }) })
  assert.ok(view.find({ text: 'Issues' }))
  assert.ok(view.find({ text: 'acme/web-app' }))
  assert.ok(view.find({ text: /Add keyboard shortcuts/ }))
  assert.equal(view.find({ text: 'enhancement' }), null)
  assert.ok(view.find({ text: /Sidebar panel flickers/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('asks the worker for the selected issue state', async () => {
  let lastFilter = ''
  const view = await mount(panel, {
    host: mockHost({
      results: { 'workspace.readContext': workspace },
      requests: {
        'issues.list': (input) => {
          lastFilter = input.filter ?? 'open'
          return { snapshot: sampleSnapshot({ filter: input.filter ?? 'open' }) }
        }
      }
    })
  })
  await view.select({ label: 'Issue state' }, 'closed')
  assert.equal(lastFilter, 'closed')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('opens the repository issue list on GitHub', async () => {
  const host = makeHost({ snapshot: sampleSnapshot() })
  const view = await mount(panel, { host })
  const button = view.find({ type: 'IconButton', label: 'Open issues on GitHub' })
  assert.ok(button)
  await view.press(button)
  const calls = host.callsOf('shell.openExternal') as { url: string }[]
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.url, 'https://github.com/acme/web-app/issues')
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('opens an issue on GitHub from its row link', async () => {
  const host = makeHost({ snapshot: sampleSnapshot() })
  const view = await mount(panel, { host })
  const button = view.find({ type: 'IconButton', label: 'Open issue #42 on GitHub' })
  assert.ok(button)
  await view.press(button)
  const calls = host.callsOf('shell.openExternal') as { url: string }[]
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.url, 'https://github.com/acme/web-app/issues/42')
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('opens links in the Orca browser when configured', async () => {
  let request: Record<string, unknown> | null = null
  const view = await mount(panel, {
    host: mockHost({
      settings: { openLinksIn: 'orca', orcaPlacement: 'tab' },
      results: { 'workspace.readContext': workspace },
      requests: {
        'issues.list': { snapshot: sampleSnapshot() },
        'browser.open': (input: Record<string, unknown>) => {
          request = input
          return { ok: true }
        }
      }
    })
  })
  await view.settled()
  await new Promise((resolve) => setTimeout(resolve, 20))
  const button = view.find({ type: 'IconButton', label: 'Open issue #42 on GitHub' })
  assert.ok(button)
  await view.press(button)
  const captured = request as Record<string, unknown> | null
  assert.ok(captured)
  assert.equal(captured.url, 'https://github.com/acme/web-app/issues/42')
  assert.equal(captured.placement, 'tab')
  assert.equal(view.host.callsOf('shell.openExternal').length, 0)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('hides Start Agent while the form is open and restores it on cancel', async () => {
  const view = await mount(panel, { host: detailHost() })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  assert.ok(view.find({ type: 'Button', text: 'Start Agent' }))
  await view.press({ type: 'Button', text: 'Start Agent' })
  await view.settled()
  assert.equal(view.find({ type: 'Button', text: 'Start Agent' }), null)
  await view.press({ type: 'Button', text: 'Cancel' })
  assert.ok(view.find({ type: 'Button', text: 'Start Agent' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('requires an agent when Orca has no default', async () => {
  const view = await mount(panel, {
    host: detailHost({
      'agents.installed': {
        agents: [{ id: 'opencode2', name: 'OpenCode 2', default: false }]
      }
    })
  })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  await view.press({ text: 'Start Agent' })
  await view.settled()

  const select = view.find({ type: 'Select', label: 'Agent' })
  assert.ok(select)
  assert.equal(view.valueOf(select), '')
  const start = view.find({ type: 'Button', text: 'Start agent' })
  assert.ok(start)
  assert.equal(start.disabled, true)
  assert.ok(view.find({ type: 'Button', text: 'Show prompt' }))
  assert.equal(view.find({ type: 'Button', text: 'Create' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows a repo-default dropdown when git has no branches', async () => {
  const view = await mount(panel, {
    host: detailHost({
      'branches.list': { branches: [], current: null }
    })
  })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  await view.press({ text: 'Start Agent' })
  await view.settled()

  const base = view.find({ type: 'Select', label: 'Base branch' })
  assert.ok(base)
  assert.equal(view.valueOf(base), '__default__')
  assert.ok(view.find({ text: /No local branches found/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('falls back to a text branch when git cannot list branches', async () => {
  const view = await mount(panel, {
    host: detailHost({
      'branches.list': {
        problem: {
          code: 'branches_failed',
          message: 'Not a git repository.',
          next: 'Type the base branch instead.'
        }
      }
    })
  })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  await view.press({ text: 'Start Agent' })
  await view.settled()

  assert.ok(view.find({ type: 'Input', label: 'Base branch' }))
  assert.ok(view.find({ text: /Not a git repository/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('starts work with the default installed agent', async () => {
  let startInput: Record<string, unknown> | null = null
  let opened: Record<string, unknown> | null = null
  const view = await mount(panel, {
    host: detailHost({
      'agents.installed': {
        agents: [
          { id: 'claude-agent-teams', name: 'Claude Agent Teams', default: false },
          { id: 'opencode2', name: 'OpenCode 2', default: true }
        ]
      },
      'work.start': (input: Record<string, unknown>) => {
        startInput = input
        return {
          created: true,
          worktree: { path: '/tmp/issue-42', branch: 'issue-42-flicker' }
        }
      },
      'work.open': (input: Record<string, unknown>) => {
        opened = input
        return { ok: true }
      }
    })
  })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  await view.press({ text: 'Start Agent' })
  await view.settled()

  const name = view.find({ type: 'Input', label: 'Workspace name' })
  assert.ok(name)
  assert.match(String(name.props.value), /^issue-42-/)
  assert.ok(view.find({ type: 'Select', label: 'Agent' }))
  const base = view.find({ type: 'Select', label: 'Base branch' })
  assert.ok(base)
  assert.equal(view.valueOf(base), 'main')
  await view.select({ type: 'Select', label: 'Base branch' }, 'feature')

  await view.press({ text: 'Start agent' })
  await view.settled()
  const captured = startInput as Record<string, unknown> | null
  assert.ok(captured)
  assert.equal(captured.agent, 'opencode2')
  assert.equal(captured.baseBranch, 'feature')
  assert.equal(typeof captured.promptBody, 'string')
  assert.match(String(captured.promptBody), /shortcut/i)
  const issue = captured.issue as Record<string, unknown>
  assert.equal(issue.number, 42)
  assert.equal(issue.url, 'https://github.com/acme/web-app/issues/42')
  const openedInput = opened as Record<string, unknown> | null
  assert.ok(openedInput)
  assert.equal(openedInput.path, '/tmp/issue-42')
  assert.equal(view.find({ type: 'Textarea', label: 'Agent prompt' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('edits the prompt before starting the agent', async () => {
  let startInput: Record<string, unknown> | null = null
  let opened: Record<string, unknown> | null = null
  const view = await mount(panel, {
    host: detailHost({
      'agents.installed': {
        agents: [{ id: 'opencode2', name: 'OpenCode 2', default: true }]
      },
      'work.start': (input: Record<string, unknown>) => {
        startInput = input
        return {
          created: true,
          worktree: {
            path: '/tmp/issue-42',
            branch: 'issue-42-flicker',
            workspaceId: 'w1'
          }
        }
      },
      'work.open': (input: Record<string, unknown>) => {
        opened = input
        return { ok: true }
      }
    })
  })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  await view.press({ text: 'Start Agent' })
  await view.settled()

  await view.press({ type: 'Button', text: 'Show prompt' })
  const prompt = view.find({ type: 'Textarea', label: 'Prompt' })
  assert.ok(prompt)
  assert.match(String(prompt.props.value), /shortcut panel closes/)
  assert.equal(String(prompt.props.value).includes('Repository:'), false)
  assert.ok(view.find({ type: 'Button', text: 'Hide prompt' }))

  await view.type(prompt, '\nExtra instructions', { replace: false })
  await view.select({ label: 'Prompt mode' }, 'preview')
  const preview = view.find({ type: 'CodeView' })
  assert.ok(preview)
  const previewCode = String(preview.props.code)
  assert.match(previewCode, /Work on GitHub issue #42/)
  assert.match(previewCode, /Repository: acme\/web-app/)
  assert.match(previewCode, /Extra instructions/)
  await view.select({ label: 'Prompt mode' }, 'write')
  await view.press({ type: 'Button', text: 'Start agent' })
  await view.settled()

  const captured = startInput as Record<string, unknown> | null
  assert.ok(captured)
  assert.equal(captured.agent, 'opencode2')
  assert.match(String(captured.promptBody), /Extra instructions/)
  const openedInput = opened as Record<string, unknown> | null
  assert.ok(openedInput)
  assert.equal(openedInput.path, '/tmp/issue-42')
  assert.equal(view.find({ text: 'Agent prompt · #42' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows a scoped prompt card when the agent fails', async () => {
  let opened: Record<string, unknown> | null = null
  const prompt = [
    'Work on GitHub issue #42: Add keyboard shortcuts',
    'Repository: acme/web-app'
  ].join('\n')
  const view = await mount(panel, {
    host: detailHost({
      'agents.installed': {
        agents: [{ id: 'opencode2', name: 'OpenCode 2', default: true }]
      },
      'work.start': () => ({
        created: true,
        worktree: {
          path: '/tmp/issue-42',
          branch: 'issue-42-flicker',
          workspaceId: 'w1'
        },
        prompt,
        agentProblem: {
          code: 'agent_launch_failed',
          message: 'The agent did not start.',
          next: 'Start it manually in the new workspace.'
        }
      }),
      'work.open': (input: Record<string, unknown>) => {
        opened = input
        return { ok: true }
      }
    })
  })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  await view.press({ text: 'Start Agent' })
  await view.settled()

  await view.press({ type: 'Button', text: 'Start agent' })
  await view.settled()

  const openedInput = opened as Record<string, unknown> | null
  assert.ok(openedInput)
  assert.equal(openedInput.path, '/tmp/issue-42')
  assert.ok(view.find({ text: 'Agent prompt · #42' }))
  assert.ok(view.find({ text: /The agent did not start/ }))
  const textarea = view.find({ type: 'Textarea', label: 'Agent prompt' })
  assert.ok(textarea)
  assert.match(String(textarea.props.value), /Work on GitHub issue #42/)

  await view.emit('workspace.changed', {
    context: {
      workspaceId: 'w2',
      branch: 'other',
      displayName: 'other',
      terminals: []
    }
  })
  assert.equal(view.find({ text: 'Agent prompt · #42' }), null)

  await view.emit('workspace.changed', {
    context: {
      workspaceId: 'w1',
      branch: 'main',
      displayName: 'main',
      terminals: []
    }
  })
  assert.ok(view.find({ text: 'Agent prompt · #42' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows linked workspace state and opens it', async () => {
  let opened: Record<string, unknown> | null = null
  const view = await mount(panel, {
    host: detailHost({
      'workspaces.linked': {
        workspaces: [
          {
            issueNumber: 42,
            worktreeId: 'repo-1::/tmp/issue-42',
            name: 'issue-42-fix',
            branch: 'issue/42-fix',
            path: '/tmp/issue-42',
            state: 'working',
            lastActivityAt: Date.now()
          }
        ]
      },
      'work.open': (input: Record<string, unknown>) => {
        opened = input
        return { ok: true }
      }
    })
  })
  await view.settled()

  const branch = view.find({ type: 'IconButton', label: 'Open workspace for issue #42' })
  assert.ok(branch)
  assert.equal(branch.props.tone, 'accent')
  assert.match(String(branch.props.tooltip), /Working/)
  await view.press(branch)
  const firstOpen = opened as Record<string, unknown> | null
  assert.ok(firstOpen)
  assert.equal(firstOpen.path, '/tmp/issue-42')

  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  assert.ok(view.find({ text: 'Orca workspace' }))
  assert.ok(view.find({ text: 'issue-42-fix' }))
  assert.ok(view.find({ text: 'Working' }))

  const open = view.find({ type: 'Button', text: 'Open' })
  assert.ok(open)
  await view.press(open)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows linked agent state in the issue list row', async () => {
  let opened: Record<string, unknown> | null = null
  const view = await mount(panel, {
    host: detailHost({
      'workspaces.linked': {
        workspaces: [
          {
            issueNumber: 42,
            worktreeId: 'repo-1::/tmp/issue-42',
            name: 'issue-42-fix',
            branch: 'issue/42-fix',
            path: '/tmp/issue-42',
            state: 'working',
            lastActivityAt: Date.now(),
            agents: [
              {
                kind: 'opencode2',
                state: 'working',
                title: 'Add time scrubber',
                updatedAt: Date.now()
              }
            ]
          }
        ]
      },
      'work.open': (input: Record<string, unknown>) => {
        opened = input
        return { ok: true }
      }
    })
  })
  await view.settled()

  assert.ok(view.find({ text: 'Agent working' }))
  const agent = view.find({
    type: 'IconButton',
    label: 'Open workspace for issue #42'
  })
  assert.ok(agent)
  assert.equal(agent.props.icon, 'agent')
  assert.equal(agent.props.tone, 'accent')
  assert.match(String(agent.props.tooltip), /opencode2/)
  assert.match(String(agent.props.tooltip), /Add time scrubber/)
  await view.press(agent)
  const openedInput = opened as Record<string, unknown> | null
  assert.ok(openedInput)
  assert.equal(openedInput.path, '/tmp/issue-42')
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows merged worktrees and opens the pull request', async () => {
  const view = await mount(panel, {
    host: detailHost({
      'workspaces.linked': {
        workspaces: [
          {
            issueNumber: 42,
            worktreeId: 'repo-1::/tmp/issue-42',
            name: 'issue-42-fix',
            branch: 'issue/42-fix',
            path: '/tmp/issue-42',
            state: 'active',
            lastActivityAt: Date.now(),
            merged: true,
            agents: [
              {
                kind: 'opencode2',
                state: 'done',
                title: 'Add time scrubber',
                updatedAt: Date.now()
              }
            ],
            pullRequest: {
              number: 229,
              title: 'Add time scrubber and compact timelines',
              url: 'https://github.com/acme/web-app/pull/229',
              state: 'merged',
              headRefOid: 'abc123',
              mergedAt: Date.now()
            }
          }
        ]
      }
    })
  })
  await view.settled()

  assert.ok(view.find({ text: 'Merged' }))
  const merged = view.find({
    type: 'IconButton',
    label: 'Open merged pull request #229 on GitHub'
  })
  assert.ok(merged)
  assert.equal(merged.props.icon, 'check')
  assert.equal(merged.props.tone, 'success')
  assert.match(String(merged.props.tooltip), /PR #229 merged/)
  await view.press(merged)
  const calls = view.host.callsOf('shell.openExternal') as { url: string }[]
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.url, 'https://github.com/acme/web-app/pull/229')

  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  const chip = view.find({ type: 'Button', text: 'Merged' })
  assert.ok(chip)
  assert.equal(chip.props.icon, 'check')
  await view.press(chip)
  const after = view.host.callsOf('shell.openExternal') as { url: string }[]
  assert.equal(after.length, 2)
  assert.equal(after[1]?.url, 'https://github.com/acme/web-app/pull/229')
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows Merged only when every linked worktree is merged', async () => {
  const merged = {
    issueNumber: 42,
    worktreeId: 'repo-1::/tmp/issue-42',
    name: 'issue-42-fix',
    branch: 'issue/42-fix',
    path: '/tmp/issue-42',
    state: 'active' as const,
    lastActivityAt: Date.now(),
    merged: true,
    pullRequest: {
      number: 229,
      title: 'Add time scrubber',
      url: 'https://github.com/acme/web-app/pull/229',
      state: 'merged' as const,
      headRefOid: 'abc123',
      mergedAt: Date.now()
    }
  }
  const working = {
    issueNumber: 42,
    worktreeId: 'repo-1::/tmp/issue-42-follow-up',
    name: 'issue-42-follow-up',
    branch: 'issue/42-follow-up',
    path: '/tmp/issue-42-follow-up',
    state: 'working' as const,
    lastActivityAt: Date.now(),
    agents: [
      {
        kind: 'opencode2',
        state: 'working' as const,
        title: 'Follow-up fix',
        updatedAt: Date.now()
      }
    ]
  }

  const mixed = await mount(panel, {
    host: detailHost({
      'workspaces.linked': { workspaces: [merged, working] }
    })
  })
  await mixed.settled()
  assert.ok(mixed.find({ text: '2 workspaces' }))
  const agent = mixed.find({
    type: 'IconButton',
    label: 'Open workspace for issue #42'
  })
  assert.ok(agent)
  assert.equal(agent.props.icon, 'agent')
  const mixedRow = mixed.find({ type: 'ListItem' })
  assert.ok(mixedRow)
  await mixed.press(mixedRow)
  assert.ok(mixed.find({ type: 'Button', text: 'Merged' }))
  assert.ok(mixed.find({ type: 'Button', text: 'Agent working' }))
  await mixed.unmount()

  const all = await mount(panel, {
    host: detailHost({
      'workspaces.linked': {
        workspaces: [
          merged,
          {
            ...merged,
            worktreeId: 'repo-1::/tmp/issue-42-second',
            name: 'issue-42-second',
            path: '/tmp/issue-42-second'
          }
        ]
      }
    })
  })
  await all.settled()
  assert.ok(all.find({ text: 'Merged' }))
  assert.ok(
    all.find({
      type: 'IconButton',
      label: 'Open merged pull request #229 on GitHub'
    })
  )
  assert.deepEqual(all.errors, [])
  await all.unmount()
})

test('filters merged worktrees', async () => {
  const view = await mount(panel, {
    host: detailHost({
      'workspaces.linked': {
        workspaces: [
          {
            issueNumber: 42,
            worktreeId: 'repo-1::/tmp/issue-42',
            name: 'issue-42-fix',
            branch: 'issue/42-fix',
            path: '/tmp/issue-42',
            state: 'active',
            lastActivityAt: Date.now(),
            merged: true,
            pullRequest: {
              number: 229,
              title: 'Add time scrubber',
              url: 'https://github.com/acme/web-app/pull/229',
              state: 'merged'
            }
          },
          {
            issueNumber: 31,
            worktreeId: 'repo-1::/tmp/issue-31',
            name: 'issue-31-fix',
            branch: 'issue/31-fix',
            path: '/tmp/issue-31',
            state: 'working',
            lastActivityAt: Date.now(),
            agents: [
              {
                kind: 'opencode2',
                state: 'working',
                title: 'Cache work',
                updatedAt: Date.now()
              }
            ]
          }
        ]
      }
    })
  })
  await view.settled()
  await view.press({ type: 'Button', text: /Filters/ })
  await view.select({ label: 'Workspace' }, 'merged')
  assert.ok(view.find({ text: /Add keyboard shortcuts/ }))
  assert.equal(view.find({ text: /Cache the issue list/ }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('marks the current workspace instead of offering Open', async () => {
  const view = await mount(panel, {
    host: detailHost({
      'workspaces.linked': {
        workspaces: [
          {
            issueNumber: 42,
            worktreeId: 'repo-1::/tmp/issue-42',
            name: 'issue-42-current',
            branch: 'main',
            path: '/tmp/issue-42',
            state: 'active',
            lastActivityAt: Date.now()
          }
        ]
      }
    })
  })
  await view.settled()
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  assert.ok(view.find({ text: 'Current' }))
  assert.equal(view.find({ type: 'Button', text: 'Open' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows pull requests linked to the issue', async () => {
  const view = await mount(panel, {
    host: detailHost({
      'issues.detail': {
        detail: sampleDetail({
          pullRequests: [
            {
              number: 124,
              title: 'Merged fix',
              state: 'merged',
              url: 'https://github.com/acme/web-app/pull/124'
            },
            {
              number: 123,
              title: 'Open fix',
              state: 'open',
              url: 'https://github.com/acme/web-app/pull/123'
            },
            {
              number: 122,
              title: 'Closed fix',
              state: 'closed',
              url: 'https://github.com/acme/web-app/pull/122'
            }
          ]
        })
      }
    })
  })
  await view.settled()
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  assert.ok(view.find({ text: 'Pull requests' }))
  assert.ok(view.find({ text: /Merged fix/ }))
  assert.ok(view.find({ text: 'Merged' }))
  assert.ok(view.find({ text: /Open fix/ }))
  assert.ok(view.find({ text: /Closed fix/ }))

  const link = view.find({
    type: 'IconButton',
    label: 'Open pull request #123 on GitHub'
  })
  assert.ok(link)
  await view.press(link)
  const calls = view.host.callsOf('shell.openExternal') as { url: string }[]
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.url, 'https://github.com/acme/web-app/pull/123')
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows linked agent activity and opens its workspace', async () => {
  let opened: Record<string, unknown> | null = null
  const view = await mount(panel, {
    host: detailHost({
      'workspaces.linked': {
        workspaces: [
          {
            issueNumber: 42,
            worktreeId: 'repo-1::/tmp/issue-42-working',
            name: 'issue-42-working',
            branch: 'issue/42-working',
            path: '/tmp/issue-42-working',
            state: 'working',
            lastActivityAt: Date.now(),
            agents: [
              {
                kind: 'opencode2',
                state: 'working',
                title: 'Add time scrubber',
                updatedAt: Date.now()
              }
            ]
          },
          {
            issueNumber: 42,
            worktreeId: 'repo-1::/tmp/issue-42-waiting',
            name: 'issue-42-waiting',
            branch: 'issue/42-waiting',
            path: '/tmp/issue-42-waiting',
            state: 'needs-input',
            lastActivityAt: Date.now() - 1000,
            agents: [
              {
                kind: 'claude',
                state: 'waiting',
                title: null,
                updatedAt: Date.now() - 1000
              }
            ]
          }
        ]
      },
      'work.open': (input: Record<string, unknown>) => {
        opened = input
        return { ok: true }
      }
    })
  })
  await view.settled()
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)

  const working = view.find({ type: 'Button', text: 'Agent working' })
  assert.ok(working)
  assert.equal(working.props.icon, 'agent')
  assert.equal(working.props.tone, 'accent')
  assert.match(String(working.props.tooltip), /opencode2/)
  assert.match(String(working.props.tooltip), /Add time scrubber/)
  await view.press(working)
  const openedInput = opened as Record<string, unknown> | null
  assert.ok(openedInput)
  assert.equal(openedInput.path, '/tmp/issue-42-working')

  const waiting = view.find({ type: 'Button', text: 'Agent needs you' })
  assert.ok(waiting)
  assert.equal(waiting.props.tone, 'warning')
  assert.match(String(waiting.props.tooltip), /claude/)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows the changed-file count on the workspace card', async () => {
  const view = await mount(panel, {
    host: detailHost({
      'workspaces.linked': {
        workspaces: [
          {
            issueNumber: 42,
            worktreeId: 'repo-1::/tmp/issue-42',
            name: 'issue-42-fix',
            branch: 'issue/42-fix',
            path: '/tmp/issue-42',
            state: 'working',
            lastActivityAt: Date.now(),
            changedFiles: 3
          }
        ]
      }
    })
  })
  await view.settled()
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  assert.ok(view.find({ text: /3 changes/ }))
  assert.equal(view.find({ type: 'Button', text: 'Changes' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('uses the configured default agent and base branch', async () => {
  const view = await mount(panel, {
    host: detailHost(
      {
        'agents.installed': {
          agents: [
            { id: 'opencode2', name: 'OpenCode 2', default: true },
            { id: 'claude-agent-teams', name: 'Claude Agent Teams', default: false }
          ]
        }
      },
      { defaultAgent: 'claude-agent-teams', defaultBaseBranch: 'repo' }
    )
  })
  await view.settled()
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  await view.press({ text: 'Start Agent' })
  await view.settled()

  const agent = view.find({ type: 'Select', label: 'Agent' })
  assert.ok(agent)
  assert.equal(view.valueOf(agent), 'claude-agent-teams')
  const base = view.find({ type: 'Select', label: 'Base branch' })
  assert.ok(base)
  assert.equal(view.valueOf(base), '__default__')
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('previews the configured prompt closing instructions', async () => {
  const view = await mount(panel, {
    host: detailHost({}, { promptClosing: 'Custom closing instruction' })
  })
  await view.settled()
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  await view.press({ text: 'Start Agent' })
  await view.press({ text: 'Show prompt' })
  await view.select({ label: 'Prompt mode' }, 'preview')
  const preview = view.find({ type: 'CodeView' })
  assert.ok(preview)
  const code = String(preview.props.code)
  assert.match(code, /Custom closing instruction/)
  assert.equal(code.includes('Implement the fix'), false)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('edits issue title and body', async () => {
  let updateInput: Record<string, unknown> | null = null
  const view = await mount(panel, {
    host: detailHost({
      'issues.update': (input: Record<string, unknown>) => {
        updateInput = input
        return { ok: true }
      }
    })
  })
  await view.settled()
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)

  const edit = view.find({
    type: 'IconButton',
    label: 'Edit issue title and body'
  })
  assert.ok(edit)
  await view.press(edit)

  const title = view.find({ type: 'Input', label: 'Title' })
  assert.ok(title)
  assert.match(String(title.props.value), /Add keyboard shortcuts/)
  await view.type(title, 'Updated issue title', { replace: true })
  const body = view.find({ type: 'Textarea', label: 'Description' })
  assert.ok(body)
  await view.type(body, 'Updated issue body', { replace: true })
  await view.select({ label: 'Issue body mode' }, 'preview')
  assert.ok(view.find({ type: 'Markdown', text: /Updated issue body/ }))

  await view.press({ type: 'Button', text: 'Save' })
  await view.settled()
  const captured = updateInput as Record<string, unknown> | null
  assert.ok(captured)
  assert.equal(captured.title, 'Updated issue title')
  assert.equal(captured.body, 'Updated issue body')
  assert.ok(view.find({ text: 'Updated issue title' }))
  assert.equal(view.find({ type: 'Textarea', label: 'Description' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('links activity references to their source', async () => {
  const view = await mount(panel, {
    host: detailHost({
      'issues.detail': {
        detail: sampleDetail({
          events: [
            sampleEvent({
              event: 'referenced',
              actor: 'alice',
              referenceUrl: 'https://github.com/acme/web-app/commit/abc123'
            })
          ]
        })
      }
    })
  })
  await view.settled()
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  const onlyComments = view.find({ type: 'Checkbox', label: 'Only comments' })
  assert.ok(onlyComments)
  await view.toggle(onlyComments)

  const link = view.find({ type: 'Link', text: 'referenced this' })
  assert.ok(link)
  await view.press(link)
  const calls = view.host.callsOf('shell.openExternal') as { url: string }[]
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.url, 'https://github.com/acme/web-app/commit/abc123')
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows needs-input banner and workspace filters', async () => {
  let opened: Record<string, unknown> | null = null
  const view = await mount(panel, {
    host: detailHost({
      'workspaces.linked': {
        workspaces: [
          {
            issueNumber: 42,
            worktreeId: 'repo-1::/tmp/issue-42',
            name: 'issue-42-waiting',
            branch: 'issue/42-waiting',
            path: '/tmp/issue-42',
            state: 'needs-input',
            lastActivityAt: Date.now()
          },
          {
            issueNumber: 31,
            worktreeId: 'repo-1::/tmp/issue-31',
            name: 'issue-31-working',
            branch: 'issue/31-working',
            path: '/tmp/issue-31',
            state: 'working',
            lastActivityAt: Date.now() - 1000
          }
        ]
      },
      'work.open': (input: Record<string, unknown>) => {
        opened = input
        return { ok: true }
      }
    })
  })
  await view.settled()

  assert.ok(view.find({ text: /issue-42-waiting is waiting for you/ }))
  await view.press({ type: 'Button', text: 'Open' })
  const openedInput = opened as Record<string, unknown> | null
  assert.ok(openedInput)
  assert.equal(openedInput.path, '/tmp/issue-42')

  await view.press({ type: 'Button', text: /Filters/ })
  await view.select({ label: 'Workspace' }, 'needs-input')
  assert.ok(view.find({ text: /Add keyboard shortcuts/ }))
  assert.equal(view.find({ text: /Cache the issue list/ }), null)
  assert.equal(view.find({ text: /is waiting for you/ }), null)

  await view.select({ label: 'Workspace' }, 'working')
  assert.equal(view.find({ text: /Add keyboard shortcuts/ }), null)
  assert.ok(view.find({ text: /Cache the issue list/ }))

  await view.select({ label: 'Workspace' }, 'all')
  assert.ok(view.find({ text: /Add keyboard shortcuts/ }))
  assert.ok(view.find({ text: /Cache the issue list/ }))
  assert.ok(view.find({ text: /is waiting for you/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows issue details and comments inside the panel', async () => {
  const host = mockHost({
    results: { 'workspace.readContext': workspace },
    requests: {
      'issues.list': { snapshot: sampleSnapshot() },
      'issues.detail': { detail: sampleDetail() }
    }
  })
  const view = await mount(panel, { host })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  assert.ok(view.find({ text: /opened this issue/ }))
  const markdowns = view.findAll({ type: 'Markdown' })
  assert.ok(markdowns[0])
  assert.match(String(markdowns[0].props.content), /The shortcut panel closes/)
  assert.ok(markdowns[1])
  assert.match(String(markdowns[1].props.content), /I can reproduce/)
  assert.ok(view.find({ text: /bob/ }))

  const github = view.find({ type: 'IconButton', label: 'Open issue on GitHub' })
  assert.ok(github)
  await view.press(github)
  const calls = host.callsOf('shell.openExternal') as { url: string }[]
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.url, 'https://github.com/acme/web-app/issues/42')

  await view.press({ text: '← Back' })
  assert.ok(view.find({ text: /Add keyboard shortcuts/ }))
  assert.equal(view.find({ type: 'Markdown' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('filters activity to comments and remembers the preference', async () => {
  const view = await mount(panel, { host: detailHost() })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  assert.equal(view.find({ text: /self-assigned/ }), null)

  const checkbox = view.find({ type: 'Checkbox', label: 'Only comments' })
  assert.ok(checkbox)
  await view.toggle(checkbox)
  assert.ok(view.find({ text: /self-assigned/ }))
  assert.ok(
    view
      .findAll({ type: 'Markdown' })
      .some((markdown) => String(markdown.props.content).includes('I can reproduce'))
  )
  await view.toggle(checkbox)
  assert.equal(view.find({ text: /self-assigned/ }), null)
  await view.unmount()

  const remembered = await mount(panel, {
    host: detailHost(),
    persisted: { plugin: { 'only-comments': true } }
  })
  const rememberedRow = remembered.find({ type: 'ListItem' })
  assert.ok(rememberedRow)
  await remembered.press(rememberedRow)
  assert.equal(remembered.find({ text: /self-assigned/ }), null)
  assert.ok(remembered.find({ type: 'Checkbox', label: 'Only comments' }))
  await remembered.unmount()
})

test('quotes a comment into the composer', async () => {
  const view = await mount(panel, { host: detailHost() })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)

  const reply = view.find({ text: 'Reply' })
  assert.ok(reply)
  await view.press(reply)

  const textarea = view.find({ type: 'Textarea' })
  assert.ok(textarea)
  assert.match(String(textarea.props.value), /@bob commented/)
  assert.match(String(textarea.props.value), /Thanks for the report/)
  assert.equal(String(textarea.props.value).includes('View comment'), false)
  assert.ok(view.find({ text: /Replying to/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('previews a comment before posting', async () => {
  const view = await mount(panel, { host: detailHost() })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)

  await view.type({ type: 'Textarea' }, '**Preview me**')
  await view.select({ type: 'Tabs' }, 'preview')
  const preview = view
    .findAll({ type: 'Markdown' })
    .find((markdown) => String(markdown.props.content) === '**Preview me**')
  assert.ok(preview)
  assert.equal(view.find({ type: 'Textarea' }), null)

  await view.select({ type: 'Tabs' }, 'write')
  assert.equal(view.valueOf({ type: 'Textarea' }), '**Preview me**')
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('loads the next 20 comments', async () => {
  const comments = Array.from({ length: 20 }, (_, index) =>
    sampleComment({
      id: `comment-${index}`,
      body: `Comment ${index}`,
      createdAt: 1_704_100_000_000 + index * 1000
    })
  )
  const detail = sampleDetail({ comments, commentsHasMore: true })
  let page = 0
  const view = await mount(panel, {
    host: mockHost({
      results: { 'workspace.readContext': workspace },
      requests: {
        'issues.list': { snapshot: sampleSnapshot() },
        'issues.detail': { detail },
        'issues.comments': (input: { page: number }) => {
          page = input.page
          return {
            comments: [sampleComment({ id: 'comment-20', body: 'Comment 20' })],
            hasMore: false
          }
        }
      }
    })
  })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)

  const loadMore = view.find({ text: 'Load more comments' })
  assert.ok(loadMore)
  await view.press(loadMore)
  assert.equal(page, 2)
  assert.ok(
    view
      .findAll({ type: 'Markdown' })
      .some((markdown) => String(markdown.props.content) === 'Comment 20')
  )
  assert.equal(view.find({ text: 'Load more comments' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('posts a comment from the detail view', async () => {
  let body = ''
  const view = await mount(panel, {
    host: detailHost({
      'issues.comment': (input: { body: string }) => {
        body = input.body
        return { ok: true }
      }
    })
  })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  await view.type({ type: 'Textarea' }, 'Looks good to me')
  await view.press({ text: 'Comment' })
  assert.equal(body, 'Looks good to me')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('edits a comment from the detail view', async () => {
  let input: Record<string, unknown> = {}
  const view = await mount(panel, {
    host: detailHost({
      'issues.editComment': (value: Record<string, unknown>) => {
        input = value
        return { ok: true }
      }
    })
  })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)

  const edit = view.find({ type: 'Button', text: 'Edit' })
  assert.ok(edit)
  await view.press(edit)

  const textarea = view.find({ type: 'Textarea', label: 'Edit comment' })
  assert.ok(textarea)
  assert.match(String(textarea.props.value), /I can reproduce/)
  await view.type(textarea, 'Updated comment body', { replace: true })
  await view.select({ label: 'Comment edit mode' }, 'preview')
  assert.ok(
    view
      .findAll({ type: 'Markdown' })
      .some((markdown) => String(markdown.props.content) === 'Updated comment body')
  )
  await view.select({ label: 'Comment edit mode' }, 'write')
  await view.press({ type: 'Button', text: 'Save' })
  await view.settled()

  assert.equal(input.commentId, 'comment-1')
  assert.equal(input.body, 'Updated comment body')
  assert.equal(view.find({ type: 'Textarea', label: 'Edit comment' }), null)
  assert.ok(
    view
      .findAll({ type: 'Markdown' })
      .some((markdown) => String(markdown.props.content) === 'Updated comment body')
  )
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('confirms and deletes a comment', async () => {
  let input: Record<string, unknown> = {}
  const view = await mount(panel, {
    host: detailHost({
      'issues.deleteComment': (value: Record<string, unknown>) => {
        input = value
        return { ok: true }
      }
    })
  })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  assert.ok(view.find({ text: /3 comments/ }))

  await view.press({ type: 'Button', text: 'Delete' })
  const confirm = view.find({ type: 'Callout' })
  assert.equal(confirm?.props.title, 'Delete this comment?')
  await view.press({ type: 'Button', text: 'Delete comment' })
  await view.settled()

  assert.equal(input.commentId, 'comment-1')
  assert.equal(
    view
      .findAll({ type: 'Markdown' })
      .some((markdown) => String(markdown.props.content).includes('I can reproduce')),
    false
  )
  assert.ok(view.find({ text: /2 comments/ }))
  assert.equal(view.find({ type: 'Callout' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('only offers edit and delete on your own comments', async () => {
  const view = await mount(panel, {
    host: detailHost({
      'issues.detail': {
        detail: sampleDetail({
          comments: [sampleComment({ author: 'alice' })]
        })
      }
    })
  })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  assert.equal(view.find({ type: 'Button', text: 'Edit' }), null)
  assert.equal(view.find({ type: 'Button', text: 'Delete' }), null)
  assert.ok(view.find({ type: 'Button', text: 'Reply' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('does not edit a truncated comment', async () => {
  const view = await mount(panel, {
    host: detailHost({
      'issues.detail': {
        detail: sampleDetail({
          comments: [sampleComment({ truncated: true })]
        })
      }
    })
  })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  const edit = view.find({ type: 'Button', text: 'Edit' })
  assert.ok(edit)
  assert.equal(edit.props.disabled, true)
  assert.match(String(edit.props.tooltip), /8,000 characters/)
  assert.equal(view.find({ type: 'Textarea', label: 'Edit comment' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('confirms and closes an issue', async () => {
  let state: { state?: string; reason?: string } = {}
  const view = await mount(panel, {
    host: detailHost({
      'issues.setState': (input: { state: string; reason?: string }) => {
        state = input
        return { ok: true }
      }
    })
  })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  await view.press({ text: /Triage/ })
  await view.press({ text: 'Close issue' })
  const confirm = view.find({ type: 'Callout' })
  assert.equal(confirm?.props.title, 'Close this issue?')
  await view.press({ text: 'Close as completed' })
  assert.equal(state.state, 'closed')
  assert.equal(state.reason, 'completed')
  assert.ok(view.find({ text: 'Reopen issue' }))
  await view.unmount()
})

test('reopens without confirmation and omits the close reason', async () => {
  let input: Record<string, unknown> = {}
  const closed = sampleDetail()
  closed.issue = { ...closed.issue, state: 'closed', stateReason: 'completed' }
  const view = await mount(panel, {
    host: mockHost({
      results: { 'workspace.readContext': workspace },
      requests: {
        'issues.list': { snapshot: sampleSnapshot() },
        'issues.detail': { detail: closed },
        'issues.setState': (value: Record<string, unknown>) => {
          input = value
          return { ok: true }
        }
      }
    })
  })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  await view.press({ text: /Triage/ })
  await view.press({ text: 'Reopen issue' })
  assert.equal(input.state, 'open')
  assert.equal('reason' in input, false)
  assert.ok(view.find({ text: 'Close issue' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('assigns the issue to me', async () => {
  let assign: boolean | undefined
  const view = await mount(panel, {
    host: detailHost({
      'issues.assignMe': (input: { assign: boolean }) => {
        assign = input.assign
        return { ok: true }
      }
    })
  })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  await view.press({ text: /Triage/ })
  await view.press({ text: 'Assign to me' })
  assert.equal(assign, true)
  assert.ok(view.find({ text: 'Unassign me' }))
  await view.unmount()
})

test('toggles a label from the detail view', async () => {
  let label = ''
  let add: boolean | undefined
  const view = await mount(panel, {
    host: detailHost({
      'issues.setLabel': (input: { name: string; add: boolean }) => {
        label = input.name
        add = input.add
        return { ok: true }
      }
    })
  })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  await view.press({ text: /Triage/ })
  const collapsibles = view.findAll({ type: 'Collapsible' })
  assert.equal(collapsibles.length, 2)
  await view.toggle(collapsibles[0]!)
  const bug = view.find({ type: 'Checkbox', label: 'bug' })
  assert.ok(bug)
  await view.toggle(bug)
  assert.equal(label, 'bug')
  assert.equal(add, true)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('changes the milestone from the detail view', async () => {
  let milestone: number | null | undefined
  const view = await mount(panel, {
    host: detailHost({
      'issues.setMilestone': (input: { milestone: number | null }) => {
        milestone = input.milestone
        return { ok: true }
      }
    })
  })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  await view.press({ text: /Triage/ })
  const collapsibles = view.findAll({ type: 'Collapsible' })
  assert.equal(collapsibles.length, 2)
  await view.toggle(collapsibles[1]!)
  await view.select({ type: 'Select' }, '1')
  assert.equal(milestone, 1)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('waits for Enter and ignores repeated Enter for the same search', async () => {
  let requests = 0
  let lastSearch = ''
  const view = await mount(panel, {
    host: mockHost({
      results: { 'workspace.readContext': workspace },
      requests: {
        'issues.list': (input) => {
          requests++
          lastSearch = input.search ?? ''
          return { snapshot: sampleSnapshot() }
        }
      }
    })
  })
  assert.equal(requests, 1)

  await view.type({ type: 'Input' }, 'flickers')
  assert.equal(requests, 1)
  assert.equal(lastSearch, '')

  await view.submit({ type: 'Input' })
  assert.equal(requests, 2)
  assert.equal(lastSearch, 'flickers')

  await view.submit({ type: 'Input' })
  assert.equal(requests, 2)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('sends server-side search queries', async () => {
  let lastSearch = ''
  const view = await mount(panel, {
    host: mockHost({
      results: { 'workspace.readContext': workspace },
      requests: {
        'issues.list': (input) => {
          lastSearch = input.search ?? ''
          const base = sampleSnapshot()
          const issues = lastSearch
            ? base.issues.filter((issue) =>
                issue.title.toLowerCase().includes(lastSearch.toLowerCase())
              )
            : base.issues
          return { snapshot: sampleSnapshot({ issues, totalCount: issues.length }) }
        }
      }
    })
  })
  assert.ok(view.find({ text: /Add keyboard shortcuts/ }))

  await view.type({ type: 'Input' }, 'flickers', { replace: true, submit: true })
  assert.equal(lastSearch, 'flickers')
  assert.ok(view.find({ text: /Sidebar panel flickers/ }))
  assert.equal(view.find({ text: /Add keyboard shortcuts/ }), null)

  await view.type({ type: 'Input' }, 'nothing-matches', { replace: true, submit: true })
  assert.equal(lastSearch, 'nothing-matches')
  assert.ok(view.find({ type: 'EmptyState', label: 'No matching issues' }))

  await view.press({ text: 'Clear search and filters' })
  assert.ok(view.find({ text: /Add keyboard shortcuts/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('sends sort and filter options to the worker', async () => {
  const requests: Array<Record<string, unknown>> = []
  const view = await mount(panel, {
    host: mockHost({
      results: { 'workspace.readContext': workspace },
      requests: {
        'issues.list': (input) => {
          requests.push(input)
          return { snapshot: sampleSnapshot({ totalCount: 3 }) }
        },
        'issues.repoMeta': { meta: sampleMeta }
      }
    })
  })
  await view.press({ text: /Filters/ })
  await view.settled()
  assert.ok(view.find({ type: 'Select', label: 'Label' }))

  await view.toggle({ label: 'Assigned to me' })
  assert.equal(requests.at(-1)?.assignedToMe, true)

  await view.select({ label: 'Sort' }, 'oldest')
  assert.equal(requests.at(-1)?.sort, 'oldest')

  await view.select({ label: 'Label' }, 'bug')
  assert.equal(requests.at(-1)?.label, 'bug')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('refresh buttons force a fresh list and detail request', async () => {
  const listRefreshes: boolean[] = []
  const detailRefreshes: boolean[] = []
  const view = await mount(panel, {
    host: detailHost({
      'issues.list': (input: { refresh?: boolean }) => {
        listRefreshes.push(input.refresh === true)
        return { snapshot: sampleSnapshot() }
      },
      'issues.detail': (input: { refresh?: boolean }) => {
        detailRefreshes.push(input.refresh === true)
        return { detail: sampleDetail() }
      }
    })
  })
  await view.settled()

  await view.press({ type: 'IconButton', label: 'Refresh issues' })
  await view.settled()
  assert.equal(listRefreshes.at(-1), true)

  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  await view.settled()
  assert.equal(detailRefreshes.at(-1), false)

  await view.press({ type: 'IconButton', label: 'Refresh issue' })
  await view.settled()
  assert.equal(detailRefreshes.at(-1), true)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('refreshing an issue replaces the visible detail', async () => {
  const original = sampleDetail()
  const refreshed = sampleDetail({
    issue: {
      ...original.issue,
      title: 'Freshly refreshed issue',
      body: 'This body came from the refresh.'
    }
  })
  const refreshes: boolean[] = []
  const view = await mount(panel, {
    host: detailHost({
      'issues.detail': (input: { refresh?: boolean }) => {
        refreshes.push(input.refresh === true)
        return { detail: input.refresh ? refreshed : original }
      }
    })
  })
  await view.settled()
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  await view.settled()
  assert.ok(view.find({ text: 'Add keyboard shortcuts for issue filters' }))

  await view.press({ type: 'IconButton', label: 'Refresh issue' })
  await view.settled()
  assert.equal(refreshes.at(-1), true)
  assert.ok(view.find({ text: 'Freshly refreshed issue' }))
  assert.equal(view.find({ text: 'Add keyboard shortcuts for issue filters' }), null)
  assert.ok(
    view
      .findAll({ type: 'Markdown' })
      .some((markdown) => String(markdown.props.content).includes('This body came from the refresh.'))
  )
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('revalidates when the panel becomes visible again', async () => {
  const refreshes: boolean[] = []
  const view = await mount(panel, {
    host: mockHost({
      results: { 'workspace.readContext': workspace },
      requests: {
        'issues.list': (input) => {
          refreshes.push(input.refresh === true)
          return { snapshot: sampleSnapshot() }
        }
      }
    })
  })
  await view.setVisible(false)
  await view.setVisible(true)
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(refreshes.at(-1), true)

  const afterFirstFocus = refreshes.length
  await view.setVisible(false)
  await view.setVisible(true)
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(refreshes.length, afterFirstFocus)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('does not fetch while the panel is hidden', async () => {
  const requested: string[] = []
  const view = await mount(panel, {
    host: mockHost({
      results: { 'workspace.readContext': workspace },
      requests: {
        'issues.list': (input) => {
          requested.push(input.workspaceId ?? '')
          return { snapshot: sampleSnapshot() }
        },
        'workspace.repo': {
          repo: { host: 'github.com', owner: 'other', name: 'repo' }
        }
      }
    })
  })
  await view.setVisible(false)
  const before = requested.length
  await view.emit('workspace.changed', {
    context: {
      workspaceId: 'w2',
      branch: 'other',
      displayName: 'other',
      terminals: []
    }
  })
  assert.equal(requested.length, before)

  await view.setVisible(true)
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(requested.at(-1), 'w2')
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('revalidates the open issue when the panel becomes visible again', async () => {
  let detailRefreshes = 0
  const view = await mount(panel, {
    host: mockHost({
      results: { 'workspace.readContext': workspace },
      requests: {
        'issues.list': { snapshot: sampleSnapshot() },
        'issues.detail': (input) => {
          if (input.refresh) detailRefreshes++
          return { detail: sampleDetail() }
        }
      }
    })
  })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  await view.setVisible(false)
  await view.setVisible(true)
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(detailRefreshes, 1)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('does not force a refresh when changing tabs', async () => {
  const inputs: { filter?: string; refresh?: boolean }[] = []
  const view = await mount(panel, {
    host: mockHost({
      results: { 'workspace.readContext': workspace },
      requests: {
        'issues.list': (input) => {
          inputs.push({ filter: input.filter, refresh: input.refresh })
          return { snapshot: sampleSnapshot({ filter: input.filter ?? 'open' }) }
        }
      }
    })
  })
  const afterMount = inputs.length
  await view.select({ label: 'Issue state' }, 'closed')
  await view.select({ label: 'Issue state' }, 'open')
  assert.equal(
    inputs.slice(afterMount).some((input) => input.refresh === true),
    false
  )
  assert.ok(view.find({ text: /Add keyboard shortcuts/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('follows the focused workspace', async () => {
  const requested: string[] = []
  const view = await mount(panel, {
    host: mockHost({
      results: { 'workspace.readContext': workspace },
      requests: {
        'issues.list': (input) => {
          requested.push(input.workspaceId ?? '')
          return { snapshot: sampleSnapshot() }
        },
        'workspace.repo': {
          repo: { host: 'github.com', owner: 'other', name: 'repo' }
        }
      }
    })
  })
  await view.emit('workspace.changed', {
    context: {
      workspaceId: 'w2',
      branch: 'other',
      displayName: 'other',
      terminals: []
    }
  })
  assert.equal(requested.at(-1), 'w2')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('keeps issues and detail when switching worktrees of the same repo', async () => {
  let listCalls = 0
  let detailCalls = 0
  const view = await mount(panel, {
    host: mockHost({
      results: { 'workspace.readContext': workspace },
      requests: {
        'issues.list': () => {
          listCalls += 1
          return { snapshot: sampleSnapshot({ fetchedAt: Date.now() }) }
        },
        'issues.detail': () => {
          detailCalls += 1
          return { detail: sampleDetail({ fetchedAt: Date.now() }) }
        },
        'issues.repoMeta': { meta: sampleMeta },
        'workspaces.linked': { workspaces: [] },
        'workspace.repo': {
          workspaceId: 'w2',
          repo: { host: 'github.com', owner: 'acme', name: 'web-app' }
        }
      }
    })
  })
  await view.settled()
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  await view.settled()
  const beforeList = listCalls
  const beforeDetail = detailCalls

  await view.emit('workspace.changed', {
    context: {
      workspaceId: 'w2',
      branch: 'other',
      displayName: 'other',
      terminals: []
    }
  })
  await view.settled()

  assert.equal(listCalls, beforeList)
  assert.equal(detailCalls, beforeDetail)
  assert.ok(view.find({ text: /opened this issue/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('resets and loads when switching to a different repo', async () => {
  const requested: string[] = []
  const view = await mount(panel, {
    host: mockHost({
      results: { 'workspace.readContext': workspace },
      requests: {
        'issues.list': (input) => {
          requested.push(input.workspaceId ?? '')
          return {
            snapshot:
              input.workspaceId === 'w2'
                ? sampleSnapshot({
                    fetchedAt: Date.now(),
                    repo: {
                      host: 'github.com',
                      owner: 'other',
                      name: 'repo',
                      fullName: 'other/repo'
                    }
                  })
                : sampleSnapshot({ fetchedAt: Date.now() })
          }
        },
        'issues.detail': { detail: sampleDetail() },
        'issues.repoMeta': { meta: sampleMeta },
        'workspaces.linked': { workspaces: [] },
        'workspace.repo': (input) => ({
          workspaceId: input.workspaceId,
          repo:
            input.workspaceId === 'w2'
              ? { host: 'github.com', owner: 'other', name: 'repo' }
              : { host: 'github.com', owner: 'acme', name: 'web-app' }
        })
      }
    })
  })
  await view.settled()
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  await view.settled()
  assert.ok(view.find({ text: /opened this issue/ }))

  await view.emit('workspace.changed', {
    context: {
      workspaceId: 'w2',
      branch: 'other',
      displayName: 'other',
      terminals: []
    }
  })
  await view.settled()

  assert.equal(requested.at(-1), 'w2')
  assert.equal(view.find({ text: /opened this issue/ }), null)
  assert.ok(view.find({ text: 'other/repo' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('loads more issues on request', async () => {
  let lastLimit = 0
  const view = await mount(panel, {
    host: mockHost({
      results: { 'workspace.readContext': workspace },
      requests: {
        'issues.list': (input) => {
          lastLimit = input.limit ?? 0
          return {
            snapshot: sampleSnapshot({
              hasMore: input.limit !== 40,
              issues:
                input.limit === 40
                  ? [sampleSnapshot().issues[0]!, { ...sampleSnapshot().issues[0]!, number: 99, title: 'Another issue' }]
                  : [sampleSnapshot().issues[0]!]
            })
          }
        }
      }
    })
  })
  assert.ok(view.find({ text: /Add keyboard shortcuts/ }))
  assert.equal(lastLimit, 20)
  await view.press({ text: 'Load more' })
  assert.equal(lastLimit, 40)
  assert.ok(view.find({ text: /Another issue/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows the empty state for a repo with no open issues', async () => {
  const view = await mount(panel, { host: makeHost({ snapshot: sampleSnapshot({ issues: [] }) }) })
  assert.ok(view.find({ type: 'EmptyState', label: 'No open issues' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows an actionable error when gh is not signed in', async () => {
  const view = await mount(panel, {
    host: makeHost({
      problem: {
        code: 'gh_auth',
        message: 'GitHub CLI is not signed in.',
        next: 'Run `gh auth login` in a terminal, then refresh.'
      }
    })
  })
  const state = view.find({ type: 'EmptyState', label: "Couldn't load issues" })
  assert.ok(state)
  assert.match(String(state.props.description), /GitHub CLI is not signed in\./)
  assert.ok(view.find({ text: /gh auth login/ }))
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('keeps the last list visible when a refresh fails', async () => {
  const view = await mount(panel, {
    host: makeHost({
      snapshot: sampleSnapshot({ stale: true }),
      problem: { code: 'network', message: 'Could not reach GitHub.' }
    })
  })
  const callout = view.find({ type: 'Callout' })
  assert.ok(callout)
  assert.equal(callout.props.title, 'Showing cached issues')
  assert.ok(view.find({ text: /Add keyboard shortcuts/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
