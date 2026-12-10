import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import {
  sampleComment,
  sampleDetail,
  sampleEvent,
  sampleIssue,
  sampleMeta,
  sampleSnapshot
} from './test-data'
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
  assert.ok(view.find({ text: 'Issue 清單' }))
  assert.ok(view.find({ text: 'acme/web-app' }))
  assert.ok(view.find({ text: /Add keyboard shortcuts/ }))
  assert.ok(view.find({ type: 'Badge', text: 'enhancement' }))
  assert.ok(view.find({ text: /Sidebar panel flickers/ }))
  assert.ok(view.find({ text: '3 件完成 1 件・33%' }))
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
  await view.select({ label: 'Issue 狀態' }, 'closed')
  assert.equal(lastFilter, 'closed')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('opens the repository issue list on GitHub', async () => {
  const host = makeHost({ snapshot: sampleSnapshot() })
  const view = await mount(panel, { host })
  const button = view.find({ type: 'IconButton', label: '在 GitHub 開啟 Issue 清單' })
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
  const button = view.find({ type: 'IconButton', label: '在 GitHub 開啟 Issue #42' })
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
  const button = view.find({ type: 'IconButton', label: '在 GitHub 開啟 Issue #42' })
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
  assert.ok(view.find({ type: 'Button', text: '啟動 Agent' }))
  await view.press({ type: 'Button', text: '啟動 Agent' })
  await view.settled()
  assert.equal(view.find({ type: 'Button', text: '啟動 Agent' }), null)
  await view.press({ type: 'Button', text: '取消' })
  assert.ok(view.find({ type: 'Button', text: '啟動 Agent' }))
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
  await view.press({ text: '啟動 Agent' })
  await view.settled()

  const select = view.find({ type: 'Select', label: 'Agent' })
  assert.ok(select)
  assert.equal(view.valueOf(select), '')
  const start = view.find({ type: 'Button', text: '開始啟動' })
  assert.ok(start)
  assert.equal(start.disabled, true)
  assert.ok(view.find({ type: 'Button', text: '顯示提示詞' }))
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
  await view.press({ text: '啟動 Agent' })
  await view.settled()

  const base = view.find({ type: 'Select', label: '基底分支' })
  assert.ok(base)
  assert.equal(view.valueOf(base), '__default__')
  assert.ok(view.find({ text: /找不到本機分支/ }))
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
  await view.press({ text: '啟動 Agent' })
  await view.settled()

  assert.ok(view.find({ type: 'Input', label: '基底分支' }))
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
  await view.press({ text: '啟動 Agent' })
  await view.settled()

  const name = view.find({ type: 'Input', label: '工作區名稱' })
  assert.ok(name)
  assert.match(String(name.props.value), /^issue-42-/)
  assert.ok(view.find({ type: 'Select', label: 'Agent' }))
  const base = view.find({ type: 'Select', label: '基底分支' })
  assert.ok(base)
  assert.equal(view.valueOf(base), 'main')
  await view.select({ type: 'Select', label: '基底分支' }, 'feature')

  await view.press({ text: '開始啟動' })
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
  assert.equal(view.find({ type: 'Textarea', label: 'Agent 提示詞' }), null)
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
  await view.press({ text: '啟動 Agent' })
  await view.settled()

  await view.press({ type: 'Button', text: '顯示提示詞' })
  const prompt = view.find({ type: 'Textarea', label: '提示詞' })
  assert.ok(prompt)
  assert.match(String(prompt.props.value), /shortcut panel closes/)
  assert.equal(String(prompt.props.value).includes('Repository:'), false)
  assert.ok(view.find({ type: 'Button', text: '隱藏提示詞' }))

  await view.type(prompt, '\nExtra instructions', { replace: false })
  await view.select({ label: '提示詞模式' }, 'preview')
  const preview = view.find({ type: 'CodeView' })
  assert.ok(preview)
  const previewCode = String(preview.props.code)
  assert.match(previewCode, /Work on GitHub issue #42/)
  assert.match(previewCode, /Repository: acme\/web-app/)
  assert.match(previewCode, /Extra instructions/)
  await view.select({ label: '提示詞模式' }, 'write')
  await view.press({ type: 'Button', text: '開始啟動' })
  await view.settled()

  const captured = startInput as Record<string, unknown> | null
  assert.ok(captured)
  assert.equal(captured.agent, 'opencode2')
  assert.match(String(captured.promptBody), /Extra instructions/)
  const openedInput = opened as Record<string, unknown> | null
  assert.ok(openedInput)
  assert.equal(openedInput.path, '/tmp/issue-42')
  assert.equal(view.find({ text: 'Agent 提示詞 · #42' }), null)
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
  await view.press({ text: '啟動 Agent' })
  await view.settled()

  await view.press({ type: 'Button', text: '開始啟動' })
  await view.settled()

  const openedInput = opened as Record<string, unknown> | null
  assert.ok(openedInput)
  assert.equal(openedInput.path, '/tmp/issue-42')
  assert.ok(view.find({ text: 'Agent 提示詞 · #42' }))
  assert.ok(view.find({ text: /The agent did not start/ }))
  const textarea = view.find({ type: 'Textarea', label: 'Agent 提示詞' })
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
  assert.equal(view.find({ text: 'Agent 提示詞 · #42' }), null)

  await view.emit('workspace.changed', {
    context: {
      workspaceId: 'w1',
      branch: 'main',
      displayName: 'main',
      terminals: []
    }
  })
  assert.ok(view.find({ text: 'Agent 提示詞 · #42' }))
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

  const branch = view.find({ type: 'IconButton', label: '開啟 Issue #42 的工作區' })
  assert.ok(branch)
  assert.equal(branch.props.tone, 'accent')
  assert.match(String(branch.props.tooltip), /進行中/)
  await view.press(branch)
  const firstOpen = opened as Record<string, unknown> | null
  assert.ok(firstOpen)
  assert.equal(firstOpen.path, '/tmp/issue-42')

  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  assert.ok(view.find({ text: 'Orca 工作區' }))
  assert.ok(view.find({ text: 'issue-42-fix' }))
  assert.ok(view.find({ text: '進行中' }))

  const open = view.find({ type: 'Button', text: '開啟' })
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

  assert.ok(view.find({ text: 'Agent 進行中' }))
  const agent = view.find({
    type: 'IconButton',
    label: '開啟 Issue #42 的工作區'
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

  assert.ok(view.find({ text: '已合併' }))
  const merged = view.find({
    type: 'IconButton',
    label: '在 GitHub 開啟已合併的 PR #229'
  })
  assert.ok(merged)
  assert.equal(merged.props.icon, 'check')
  assert.equal(merged.props.tone, 'success')
  assert.match(String(merged.props.tooltip), /PR #229 已合併/)
  await view.press(merged)
  const calls = view.host.callsOf('shell.openExternal') as { url: string }[]
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.url, 'https://github.com/acme/web-app/pull/229')

  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  const chip = view.find({ type: 'Button', text: '已合併' })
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
  assert.ok(mixed.find({ text: '2 個工作區' }))
  const agent = mixed.find({
    type: 'IconButton',
    label: '開啟 Issue #42 的工作區'
  })
  assert.ok(agent)
  assert.equal(agent.props.icon, 'agent')
  const mixedRow = mixed.find({ type: 'ListItem' })
  assert.ok(mixedRow)
  await mixed.press(mixedRow)
  assert.ok(mixed.find({ type: 'Button', text: '已合併' }))
  assert.ok(mixed.find({ type: 'Button', text: 'Agent 進行中' }))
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
  assert.ok(all.find({ text: '已合併' }))
  assert.ok(
    all.find({
      type: 'IconButton',
      label: '在 GitHub 開啟已合併的 PR #229'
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
  await view.press({ type: 'Button', text: /篩選/ })
  await view.select({ label: '工作區' }, 'merged')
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
  assert.ok(view.find({ text: '目前' }))
  assert.equal(view.find({ type: 'Button', text: '開啟' }), null)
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
  assert.ok(view.find({ text: 'PR' }))
  assert.ok(view.find({ text: /Merged fix/ }))
  assert.ok(view.find({ text: '已合併' }))
  assert.ok(view.find({ text: /Open fix/ }))
  assert.ok(view.find({ text: /Closed fix/ }))

  const link = view.find({
    type: 'IconButton',
    label: '在 GitHub 開啟 PR #123'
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

  const working = view.find({ type: 'Button', text: 'Agent 進行中' })
  assert.ok(working)
  assert.equal(working.props.icon, 'agent')
  assert.equal(working.props.tone, 'accent')
  assert.match(String(working.props.tooltip), /opencode2/)
  assert.match(String(working.props.tooltip), /Add time scrubber/)
  await view.press(working)
  const openedInput = opened as Record<string, unknown> | null
  assert.ok(openedInput)
  assert.equal(openedInput.path, '/tmp/issue-42-working')

  const waiting = view.find({ type: 'Button', text: 'Agent 需要你' })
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
  assert.ok(view.find({ text: /3 項變更/ }))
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
  await view.press({ text: '啟動 Agent' })
  await view.settled()

  const agent = view.find({ type: 'Select', label: 'Agent' })
  assert.ok(agent)
  assert.equal(view.valueOf(agent), 'claude-agent-teams')
  const base = view.find({ type: 'Select', label: '基底分支' })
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
  await view.press({ text: '啟動 Agent' })
  await view.press({ text: '顯示提示詞' })
  await view.select({ label: '提示詞模式' }, 'preview')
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
    label: '編輯 Issue 標題與內文'
  })
  assert.ok(edit)
  await view.press(edit)

  const title = view.find({ type: 'Input', label: '標題' })
  assert.ok(title)
  assert.match(String(title.props.value), /Add keyboard shortcuts/)
  await view.type(title, 'Updated issue title', { replace: true })
  const body = view.find({ type: 'Textarea', label: '說明' })
  assert.ok(body)
  await view.type(body, 'Updated issue body', { replace: true })
  await view.select({ label: 'Issue 內文模式' }, 'preview')
  assert.ok(view.find({ type: 'Markdown', text: /Updated issue body/ }))

  await view.press({ type: 'Button', text: '儲存' })
  await view.settled()
  const captured = updateInput as Record<string, unknown> | null
  assert.ok(captured)
  assert.equal(captured.title, 'Updated issue title')
  assert.equal(captured.body, 'Updated issue body')
  assert.ok(view.find({ text: 'Updated issue title' }))
  assert.equal(view.find({ type: 'Textarea', label: '說明' }), null)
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
  const onlyComments = view.find({ type: 'Checkbox', label: '只看留言' })
  assert.ok(onlyComments)
  await view.toggle(onlyComments)

  const link = view.find({ type: 'Link', text: '引用了此 Issue' })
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

  assert.ok(view.find({ text: /issue-42-waiting 正在等你/ }))
  await view.press({ type: 'Button', text: '開啟' })
  const openedInput = opened as Record<string, unknown> | null
  assert.ok(openedInput)
  assert.equal(openedInput.path, '/tmp/issue-42')

  await view.press({ type: 'Button', text: /篩選/ })
  await view.select({ label: '工作區' }, 'needs-input')
  assert.ok(view.find({ text: /Add keyboard shortcuts/ }))
  assert.equal(view.find({ text: /Cache the issue list/ }), null)
  assert.equal(view.find({ text: /正在等你/ }), null)

  await view.select({ label: '工作區' }, 'working')
  assert.equal(view.find({ text: /Add keyboard shortcuts/ }), null)
  assert.ok(view.find({ text: /Cache the issue list/ }))

  await view.select({ label: '工作區' }, 'all')
  assert.ok(view.find({ text: /Add keyboard shortcuts/ }))
  assert.ok(view.find({ text: /Cache the issue list/ }))
  assert.ok(view.find({ text: /正在等你/ }))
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
  assert.ok(view.find({ text: /開啟了這個 Issue/ }))
  const markdowns = view.findAll({ type: 'Markdown' })
  assert.ok(markdowns[0])
  assert.match(String(markdowns[0].props.content), /The shortcut panel closes/)
  assert.ok(markdowns[1])
  assert.match(String(markdowns[1].props.content), /I can reproduce/)
  assert.ok(view.find({ text: /bob/ }))

  const github = view.find({ type: 'IconButton', label: '在 GitHub 開啟 Issue' })
  assert.ok(github)
  await view.press(github)
  const calls = host.callsOf('shell.openExternal') as { url: string }[]
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.url, 'https://github.com/acme/web-app/issues/42')

  await view.press({ text: '← 返回' })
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
  assert.equal(view.find({ text: /指派給自己/ }), null)

  const checkbox = view.find({ type: 'Checkbox', label: '只看留言' })
  assert.ok(checkbox)
  await view.toggle(checkbox)
  assert.ok(view.find({ text: /指派給自己/ }))
  assert.ok(
    view
      .findAll({ type: 'Markdown' })
      .some((markdown) => String(markdown.props.content).includes('I can reproduce'))
  )
  await view.toggle(checkbox)
  assert.equal(view.find({ text: /指派給自己/ }), null)
  await view.unmount()

  const remembered = await mount(panel, {
    host: detailHost(),
    persisted: { plugin: { 'only-comments': true } }
  })
  const rememberedRow = remembered.find({ type: 'ListItem' })
  assert.ok(rememberedRow)
  await remembered.press(rememberedRow)
  assert.equal(remembered.find({ text: /指派給自己/ }), null)
  assert.ok(remembered.find({ type: 'Checkbox', label: '只看留言' }))
  await remembered.unmount()
})

test('quotes a comment into the composer', async () => {
  const view = await mount(panel, { host: detailHost() })
  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)

  const reply = view.find({ text: '回覆' })
  assert.ok(reply)
  await view.press(reply)

  const textarea = view.find({ type: 'Textarea' })
  assert.ok(textarea)
  assert.match(String(textarea.props.value), /@bob 留言/)
  assert.match(String(textarea.props.value), /Thanks for the report/)
  assert.equal(String(textarea.props.value).includes('View comment'), false)
  assert.ok(view.find({ text: /回覆/ }))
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

  const loadMore = view.find({ text: '載入更多留言' })
  assert.ok(loadMore)
  await view.press(loadMore)
  assert.equal(page, 2)
  assert.ok(
    view
      .findAll({ type: 'Markdown' })
      .some((markdown) => String(markdown.props.content) === 'Comment 20')
  )
  assert.equal(view.find({ text: '載入更多留言' }), null)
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
  await view.press({ text: '留言' })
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

  const edit = view.find({ type: 'Button', text: '編輯' })
  assert.ok(edit)
  await view.press(edit)

  const textarea = view.find({ type: 'Textarea', label: '編輯留言' })
  assert.ok(textarea)
  assert.match(String(textarea.props.value), /I can reproduce/)
  await view.type(textarea, 'Updated comment body', { replace: true })
  await view.select({ label: '留言編輯模式' }, 'preview')
  assert.ok(
    view
      .findAll({ type: 'Markdown' })
      .some((markdown) => String(markdown.props.content) === 'Updated comment body')
  )
  await view.select({ label: '留言編輯模式' }, 'write')
  await view.press({ type: 'Button', text: '儲存' })
  await view.settled()

  assert.equal(input.commentId, 'comment-1')
  assert.equal(input.body, 'Updated comment body')
  assert.equal(view.find({ type: 'Textarea', label: '編輯留言' }), null)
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
  assert.ok(view.find({ text: /3 則留言/ }))

  await view.press({ type: 'Button', text: '刪除' })
  const confirm = view.find({ type: 'Callout' })
  assert.equal(confirm?.props.title, '要刪除這則留言嗎？')
  await view.press({ type: 'Button', text: '刪除留言' })
  await view.settled()

  assert.equal(input.commentId, 'comment-1')
  assert.equal(
    view
      .findAll({ type: 'Markdown' })
      .some((markdown) => String(markdown.props.content).includes('I can reproduce')),
    false
  )
  assert.ok(view.find({ text: /2 則留言/ }))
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
  assert.equal(view.find({ type: 'Button', text: '編輯' }), null)
  assert.equal(view.find({ type: 'Button', text: '刪除' }), null)
  assert.ok(view.find({ type: 'Button', text: '回覆' }))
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
  const edit = view.find({ type: 'Button', text: '編輯' })
  assert.ok(edit)
  assert.equal(edit.props.disabled, true)
  assert.match(String(edit.props.tooltip), /8,000 字元/)
  assert.equal(view.find({ type: 'Textarea', label: '編輯留言' }), null)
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
  await view.press({ text: /分流/ })
  await view.press({ text: '關閉 Issue' })
  const confirm = view.find({ type: 'Callout' })
  assert.equal(confirm?.props.title, '要關閉這個 Issue 嗎？')
  await view.press({ text: '以「已完成」關閉' })
  assert.equal(state.state, 'closed')
  assert.equal(state.reason, 'completed')
  assert.ok(view.find({ text: '重新開啟 Issue' }))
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
  await view.press({ text: /分流/ })
  await view.press({ text: '重新開啟 Issue' })
  assert.equal(input.state, 'open')
  assert.equal('reason' in input, false)
  assert.ok(view.find({ text: '關閉 Issue' }))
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
  await view.press({ text: /分流/ })
  await view.press({ text: '指派給我' })
  assert.equal(assign, true)
  assert.ok(view.find({ text: '取消指派給我' }))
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
  await view.press({ text: /分流/ })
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
  await view.press({ text: /分流/ })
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
  assert.ok(view.find({ type: 'EmptyState', label: '沒有符合的 Issue' }))

  await view.press({ text: '清除搜尋與篩選' })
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
  await view.press({ text: /篩選/ })
  await view.settled()
  assert.ok(view.find({ type: 'Select', label: '標籤' }))

  await view.toggle({ label: '指派給我' })
  assert.equal(requests.at(-1)?.assignedToMe, true)

  await view.select({ label: '排序' }, 'oldest')
  assert.equal(requests.at(-1)?.sort, 'oldest')

  await view.select({ label: '標籤' }, 'bug')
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

  await view.press({ type: 'IconButton', label: '重新整理 Issue' })
  await view.settled()
  assert.equal(listRefreshes.at(-1), true)

  const row = view.find({ type: 'ListItem' })
  assert.ok(row)
  await view.press(row)
  await view.settled()
  assert.equal(detailRefreshes.at(-1), false)

  await view.press({ type: 'IconButton', label: '重新整理 Issue' })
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

  await view.press({ type: 'IconButton', label: '重新整理 Issue' })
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
  await view.select({ label: 'Issue 狀態' }, 'closed')
  await view.select({ label: 'Issue 狀態' }, 'open')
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
  assert.ok(view.find({ text: /開啟了這個 Issue/ }))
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
  assert.ok(view.find({ text: /開啟了這個 Issue/ }))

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
  assert.equal(view.find({ text: /開啟了這個 Issue/ }), null)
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
  await view.press({ text: '載入更多' })
  assert.equal(lastLimit, 40)
  assert.ok(view.find({ text: /Another issue/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows the empty state for a repo with no open issues', async () => {
  const view = await mount(panel, { host: makeHost({ snapshot: sampleSnapshot({ issues: [] }) }) })
  await view.select({ label: 'Issue 狀態' }, 'open')
  assert.ok(view.find({ type: 'EmptyState', label: '沒有開啟中的 Issue' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows an actionable error when gh is not signed in', async () => {
  const view = await mount(panel, {
    host: makeHost({
      problem: {
        code: 'gh_auth',
        message: 'GitHub CLI 尚未登入。',
        next: 'Run `gh auth login` in a terminal, then refresh.'
      }
    })
  })
  const state = view.find({ type: 'EmptyState', label: '無法載入 Issue' })
  assert.ok(state)
  assert.match(String(state.props.description), /GitHub CLI 尚未登入。/)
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
  assert.equal(callout.props.title, '目前顯示的是快取的 Issue')
  assert.ok(view.find({ text: /Add keyboard shortcuts/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

function todoSnapshot() {
  return sampleSnapshot({
    filter: 'all',
    issues: [
      sampleIssue({
        number: 50,
        title: 'Write the release notes',
        labels: [
          { name: '狀態：進行中', tone: 'warning' },
          { name: '優先：高', tone: 'danger' },
          { name: 'docs', tone: 'accent' }
        ],
        checklist: { done: 2, total: 3 }
      }),
      sampleIssue({ number: 51, title: 'Plan the next sprint', labels: [] }),
      sampleIssue({
        number: 52,
        title: 'Ship the old build',
        state: 'closed',
        labels: [{ name: '狀態：完成', tone: 'success' }]
      }),
      sampleIssue({
        number: 60,
        title: 'Font settings log',
        labels: [{ name: '筆記', tone: 'warning' }]
      })
    ]
  })
}

function todoHost(extra: Record<string, unknown> = {}) {
  return mockHost({
    results: { 'workspace.readContext': workspace },
    requests: {
      'issues.list': { snapshot: todoSnapshot() },
      'issues.detail': {
        detail: sampleDetail({
          issue: {
            ...todoSnapshot().issues[1]!,
            body: '- [ ] first\n- [x] second',
            stateReason: null,
            milestone: null
          }
        })
      },
      'workspaces.linked': { workspaces: [] },
      'agents.installed': { agents: [] },
      'branches.list': { branches: ['main'], current: 'main' },
      ...extra
    }
  })
}

test('groups todos by status with priority, checklist and notes', async () => {
  const view = await mount(panel, { host: todoHost() })
  assert.ok(view.find({ text: '3 件完成 1 件・33%' }))
  assert.ok(view.find({ text: '進行中 1' }))
  assert.ok(view.find({ type: 'Badge', text: '高' }))
  assert.ok(view.find({ type: 'Badge', text: 'docs' }))
  assert.equal(view.find({ type: 'Badge', text: '狀態：進行中' }), null)
  assert.ok(view.find({ text: '✓ 2/3' }))
  // In-progress work is listed first; the note sits in its own section.
  const rows = view.findAll({ type: 'ListItem' })
  assert.match(rows[0]!.text, /Write the release notes/)
  assert.match(rows[rows.length - 1]!.text, /Font settings log/)
  assert.ok(view.find({ type: 'Input', label: '新增筆記' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('opens the full-page board instead of showing it in the sidebar', async () => {
  const opened: unknown[] = []
  const view = await mount(panel, {
    host: todoHost({
      'board.open': (input: { workspaceId?: string }) => {
        opened.push(input)
        return { ok: true }
      }
    })
  })
  assert.equal(view.find({ label: '檢視方式' }), null)
  await view.press({ type: 'Button', text: '開啟看板（整頁）' })
  await view.settled()
  assert.deepEqual(opened, [{ workspaceId: 'w1' }])
  // The sidebar stays the list.
  assert.ok(view.find({ type: 'ListItem', text: /Write the release notes/ }))
  assert.equal(view.find({ type: 'Callout' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('explains why the board could not open', async () => {
  const view = await mount(panel, {
    host: todoHost({
      'board.open': {
        problem: {
          code: 'remote_board',
          message: '整頁看板只能開在這台電腦上的工作區。',
          next: '請切換到本機的專案，或先用側欄的清單。'
        }
      }
    })
  })
  await view.press({ type: 'Button', text: '開啟看板（整頁）' })
  await view.settled()
  const callout = view.find({ type: 'Callout' })
  assert.ok(callout)
  assert.equal(callout.props.title, '無法開啟看板')
  assert.ok(view.find({ text: '整頁看板只能開在這台電腦上的工作區。' }))
  await view.unmount()
})

test('sets status and priority from the issue detail', async () => {
  const statuses: string[] = []
  const priorities: (string | null)[] = []
  const view = await mount(panel, {
    host: todoHost({
      'issues.setStatus': (input: { status: string }) => {
        statuses.push(input.status)
        return { ok: true, labels: [{ name: '狀態：完成', tone: 'success' }], state: 'closed' }
      },
      'issues.setPriority': (input: { priority: string | null }) => {
        priorities.push(input.priority)
        return {
          ok: true,
          labels: [
            { name: '狀態：完成', tone: 'success' },
            { name: '優先：中', tone: 'warning' }
          ],
          state: 'closed'
        }
      }
    })
  })
  const row = view.find({ type: 'ListItem', text: /Plan the next sprint/ })
  assert.ok(row)
  await view.press(row)
  await view.settled()
  assert.ok(view.find({ text: '檢查清單 ✓ 1/2' }))
  await view.press({ type: 'Button', text: '完成' })
  await view.settled()
  assert.deepEqual(statuses, ['done'])
  assert.ok(view.find({ type: 'Badge', text: '已關閉' }))
  await view.press({ type: 'Button', text: '中' })
  await view.settled()
  assert.deepEqual(priorities, ['medium'])
  assert.ok(view.find({ type: 'Badge', text: '優先：中' }))
  await view.press({ text: '← 返回' })
  // The list shows the change before GitHub's search index catches up.
  assert.ok(view.find({ text: '完成 2' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('adds a todo and a note as GitHub issues', async () => {
  const created: { title: string; kind: string }[] = []
  const view = await mount(panel, {
    host: todoHost({
      'issues.create': (input: { title: string; kind: 'todo' | 'note' }) => {
        created.push({ title: input.title, kind: input.kind })
        return {
          issue: sampleIssue({
            number: 70 + created.length,
            title: input.title,
            labels: input.kind === 'note' ? [{ name: '筆記', tone: 'warning' }] : []
          })
        }
      }
    })
  })
  await view.type({ type: 'Input', label: '新增待辦' }, 'Buy a new keyboard', { submit: true })
  await view.settled()
  await view.type({ type: 'Input', label: '新增筆記' }, 'Meeting notes', { submit: true })
  await view.settled()
  assert.deepEqual(created, [
    { title: 'Buy a new keyboard', kind: 'todo' },
    { title: 'Meeting notes', kind: 'note' }
  ])
  assert.ok(view.find({ type: 'ListItem', text: /Buy a new keyboard/ }))
  assert.ok(view.find({ type: 'ListItem', text: /Meeting notes/ }))
  assert.ok(view.find({ text: '4 件完成 1 件・25%' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('shows why a status change failed', async () => {
  const view = await mount(panel, {
    host: todoHost({
      'issues.setStatus': {
        problem: { code: 'gh_auth', message: 'GitHub CLI 尚未登入。' }
      }
    })
  })
  const row = view.find({ type: 'ListItem', text: /Plan the next sprint/ })
  assert.ok(row)
  await view.press(row)
  await view.settled()
  await view.press({ type: 'Button', text: '完成' })
  await view.settled()
  const callout = view
    .findAll({ type: 'Callout' })
    .find((node) => node.props.title === '無法更新狀態或優先度')
  assert.ok(callout)
  // The issue stays open.
  assert.equal(view.find({ type: 'Badge', text: '已關閉' }), null)
  await view.unmount()
})
