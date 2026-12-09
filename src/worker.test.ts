import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const workspace = {
  id: 'w1',
  kind: 'worktree' as const,
  name: 'main',
  projectId: 'repo:not-github',
  path: '/definitely/not/a/git/checkout',
  branch: 'main',
  hostId: 'local'
}

test('rejects an invalid issue update', async () => {
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  const result = await worker.request('issues.update', {
    repo: { host: 'github.com', owner: 'acme', name: 'web-app' },
    number: 1,
    title: '   ',
    body: ''
  })
  assert.equal(result.ok, undefined)
  assert.equal(result.problem?.code, 'invalid_action')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('explains when the focused workspace is not a GitHub repo', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: 'main',
        displayName: 'main',
        terminals: []
      },
      'workspace.list': { workspaces: [workspace], truncated: false }
    }
  })
  const worker = await mountWorker(main, { host })
  const result = await worker.request('issues.list', { workspaceId: 'w1' })
  assert.equal(result.snapshot, undefined)
  assert.equal(result.problem?.code, 'no_github_repo')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('rejects an invalid issue detail request', async () => {
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  const result = await worker.request('issues.detail', {
    repo: { host: 'github.com', owner: 'acme', name: 'web-app' },
    number: 0
  })
  assert.equal(result.detail, undefined)
  assert.equal(result.problem?.code, 'invalid_issue')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('validates triage actions without calling gh', async () => {
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  const repo = { host: 'github.com', owner: 'acme', name: 'web-app' }

  const comment = await worker.request('issues.comment', { repo, number: 1, body: '   ' })
  assert.equal(comment.problem?.code, 'invalid_action')

  const editComment = await worker.request('issues.editComment', {
    repo,
    number: 1,
    commentId: 'not-a-number',
    body: 'Updated'
  })
  assert.equal(editComment.problem?.code, 'invalid_action')

  const emptyEdit = await worker.request('issues.editComment', {
    repo,
    number: 1,
    commentId: '123',
    body: '   '
  })
  assert.equal(emptyEdit.problem?.code, 'invalid_action')

  const deleteComment = await worker.request('issues.deleteComment', {
    repo,
    number: 1,
    commentId: ''
  })
  assert.equal(deleteComment.problem?.code, 'invalid_action')

  const milestone = await worker.request('issues.setMilestone', {
    repo,
    number: 1,
    milestone: 0
  })
  assert.equal(milestone.problem?.code, 'invalid_action')

  const meta = await worker.request('issues.repoMeta', {
    repo: { host: '', owner: 'acme', name: 'web-app' }
  })
  assert.equal(meta.problem?.code, 'invalid_repo')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('explains when no workspace is focused', async () => {
  const host = mockHost({ results: { 'workspace.readContext': null } })
  const worker = await mountWorker(main, { host })
  const result = await worker.request('issues.list', {})
  assert.equal(result.snapshot, undefined)
  assert.equal(result.problem?.code, 'no_workspace')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('rejects an invalid workspace open', async () => {
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  const result = await worker.request('work.open', { path: '   ' })
  assert.equal(result.ok, undefined)
  assert.equal(result.problem?.code, 'invalid_action')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('rejects an invalid start work request', async () => {
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  const result = await worker.request('work.start', {
    repo: { host: 'github.com', owner: 'acme', name: 'web-app' },
    issue: { number: 0, title: '', body: '', url: '', labels: [], milestone: null },
    name: 'issue-0'
  })
  assert.equal(result.worktree, undefined)
  assert.equal(result.problem?.code, 'invalid_issue')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('rejects invalid todo status, priority and create requests', async () => {
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  const repo = { host: 'github.com', owner: 'acme', name: 'web-app' }
  const status = await worker.request('issues.setStatus', {
    repo,
    number: 1,
    status: 'finished' as never
  })
  assert.equal(status.problem?.code, 'invalid_action')
  const badTarget = await worker.request('issues.setStatus', { repo, number: 0, status: 'done' })
  assert.equal(badTarget.problem?.code, 'invalid_issue')
  const priority = await worker.request('issues.setPriority', {
    repo,
    number: 1,
    priority: 'urgent' as never
  })
  assert.equal(priority.problem?.code, 'invalid_action')
  const empty = await worker.request('issues.create', { repo, title: '   ', kind: 'todo' })
  assert.equal(empty.problem?.code, 'invalid_action')
  const kind = await worker.request('issues.create', { repo, title: 'x', kind: 'other' as never })
  assert.equal(kind.problem?.code, 'invalid_action')
  const badRepo = await worker.request('issues.create', {
    repo: { host: 'github.com', owner: 'a b', name: 'c' },
    title: 'x',
    kind: 'todo'
  })
  assert.equal(badRepo.problem?.code, 'invalid_repo')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})
