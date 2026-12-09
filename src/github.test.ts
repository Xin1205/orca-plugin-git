import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { assert, test } from 'orca/testing'
import {
  collectPullRequests,
  detectRepo,
  issueMatchesFilter,
  labelTone,
  mapComment,
  mapIssue,
  mapIssueDetail,
  mapIssueEvent,
  parseGitHubRemote,
  problemForGhError,
  repoFromProjectId,
  sortIssuesNewest
} from './github'
import { sampleIssue } from './test-data'

const execute = promisify(execFile)

test('parses the remote forms git uses', () => {
  const expected = { host: 'github.com', owner: 'acme', name: 'web-app' }
  assert.deepEqual(parseGitHubRemote('git@github.com:acme/web-app.git'), expected)
  assert.deepEqual(parseGitHubRemote('ssh://git@github.com:22/acme/web-app.git'), expected)
  assert.deepEqual(parseGitHubRemote('https://github.com/acme/web-app.git'), expected)
  assert.deepEqual(parseGitHubRemote('https://github.com/acme/web-app'), expected)
  assert.deepEqual(parseGitHubRemote('github.com/acme/web-app'), expected)
  assert.deepEqual(parseGitHubRemote('git@github.acme.com:team/web-app.git'), {
    host: 'github.acme.com',
    owner: 'team',
    name: 'web-app'
  })
  assert.equal(parseGitHubRemote('git@gitlab.com:acme/web-app.git'), null)
  assert.equal(parseGitHubRemote('not-a-remote'), null)
})

test('reads the GitHub project id Orca already knows', () => {
  assert.deepEqual(repoFromProjectId('github:acme/web-app'), {
    host: 'github.com',
    owner: 'acme',
    name: 'web-app'
  })
  assert.deepEqual(repoFromProjectId('github:github.acme.com/team/web-app'), {
    host: 'github.acme.com',
    owner: 'team',
    name: 'web-app'
  })
  assert.equal(repoFromProjectId('gitlab:acme/web-app'), null)
  assert.equal(repoFromProjectId('repo:1234'), null)
})

test('detects a repo from project metadata and from a local git remote', async () => {
  assert.deepEqual(
    await detectRepo({
      id: 'w1',
      path: '/not/readable',
      projectId: 'github:acme/web-app',
      hostId: 'ssh:dev-box'
    }),
    { host: 'github.com', owner: 'acme', name: 'web-app' }
  )

  const directory = await mkdtemp(join(tmpdir(), 'orca-issues-test-'))
  try {
    await execute('git', ['init', directory])
    await execute('git', ['-C', directory, 'remote', 'add', 'origin', 'git@github.com:acme/web-app.git'])
    assert.deepEqual(
      await detectRepo({ id: 'w2', path: directory, projectId: 'repo:1234', hostId: 'local' }),
      { host: 'github.com', owner: 'acme', name: 'web-app' }
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('maps a GitHub issue and skips pull requests', () => {
  const issue = mapIssue({
    number: 42,
    title: 'Add keyboard shortcuts',
    state: 'open',
    html_url: 'https://github.com/acme/web-app/issues/42',
    user: { login: 'alice' },
    labels: [
      { name: 'bug', color: 'd73a4a' },
      { name: 'enhancement', color: '1d76db' },
      { name: 'bug', color: 'd73a4a' }
    ],
    assignees: [{ login: 'alice' }, { login: 'alice' }],
    comments: 3,
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2024-01-02T00:00:00Z'
  })
  assert.ok(issue)
  assert.equal(issue.number, 42)
  assert.equal(issue.author, 'alice')
  assert.deepEqual(issue.labels, [
    { name: 'bug', tone: 'danger' },
    { name: 'enhancement', tone: 'accent' }
  ])
  assert.deepEqual(issue.assignees, ['alice'])
  assert.equal(issue.comments, 3)
  assert.equal(issue.createdAt, Date.parse('2024-01-01T00:00:00Z'))

  assert.equal(
    mapIssue({
      number: 7,
      title: 'A pull request',
      html_url: 'https://github.com/acme/web-app/pull/7',
      pull_request: {}
    }),
    null
  )
})

test('maps an issue detail and its comments', () => {
  const detail = mapIssueDetail({
    number: 42,
    title: 'Add keyboard shortcuts',
    state: 'closed',
    state_reason: 'completed',
    html_url: 'https://github.com/acme/web-app/issues/42',
    body: 'A body from GitHub.',
    user: { login: 'alice' },
    labels: [{ name: 'bug', color: 'd73a4a' }],
    assignees: [],
    comments: 1,
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2024-01-02T00:00:00Z'
  })
  assert.ok(detail)
  assert.equal(detail.body, 'A body from GitHub.')
  assert.equal(detail.stateReason, 'completed')

  const comment = mapComment({
    id: 99,
    html_url: 'https://github.com/acme/web-app/issues/42#issuecomment-99',
    body: 'A comment.',
    user: { login: 'bob' },
    created_at: '2024-01-03T00:00:00Z'
  })
  assert.deepEqual(comment, {
    id: '99',
    author: 'bob',
    body: 'A comment.',
    createdAt: Date.parse('2024-01-03T00:00:00Z'),
    url: 'https://github.com/acme/web-app/issues/42#issuecomment-99'
  })
  const long = mapComment({
    id: 100,
    html_url: 'https://github.com/acme/web-app/issues/42#issuecomment-100',
    body: 'x'.repeat(8_001),
    user: { login: 'bob' },
    created_at: '2024-01-03T00:00:00Z'
  })
  assert.equal(long?.body.length, 8_000)
  assert.equal(long?.truncated, true)
  assert.equal(mapComment(null), null)
})

test('matches only issues in the selected state tab', () => {
  const open = sampleIssue()
  const closed = sampleIssue({ number: 43, state: 'closed' })
  assert.equal(issueMatchesFilter(open, 'open'), true)
  assert.equal(issueMatchesFilter(open, 'closed'), false)
  assert.equal(issueMatchesFilter(closed, 'closed'), true)
  assert.equal(issueMatchesFilter(closed, 'open'), false)
  assert.equal(issueMatchesFilter(open, 'all'), true)
  assert.equal(issueMatchesFilter(closed, 'all'), true)
})

test('maps a labeled issue event', () => {
  const event = mapIssueEvent({
    id: 12,
    event: 'labeled',
    actor: { login: 'alice' },
    created_at: '2024-01-04T00:00:00Z',
    label: { name: 'bug', color: 'd73a4a' }
  })
  assert.deepEqual(event, {
    id: '12',
    event: 'labeled',
    actor: 'alice',
    createdAt: Date.parse('2024-01-04T00:00:00Z'),
    label: { name: 'bug', tone: 'danger' },
    assignee: null,
    milestone: null,
    stateReason: null
  })
})

test('maps cross-referenced pull requests from the timeline', () => {
  const merged = mapIssueEvent({
    event: 'cross-referenced',
    actor: { login: 'alice' },
    created_at: '2024-01-04T00:00:00Z',
    source: {
      issue: {
        number: 123,
        title: 'fix: use hvc1 codec tag',
        state: 'closed',
        html_url: 'https://github.com/acme/web-app/pull/123',
        pull_request: { merged_at: '2024-01-05T00:00:00Z' }
      }
    }
  })
  assert.match(String(merged?.id), /^cross-referenced:/)
  assert.equal(merged?.referenceUrl, 'https://github.com/acme/web-app/pull/123')
  assert.deepEqual(merged?.pullRequest, {
    number: 123,
    title: 'fix: use hvc1 codec tag',
    url: 'https://github.com/acme/web-app/pull/123',
    state: 'merged'
  })
  assert.deepEqual(collectPullRequests([merged!]).map((pull) => pull.number), [123])

  const open = mapIssueEvent({
    id: 13,
    event: 'cross-referenced',
    created_at: '2024-01-04T00:00:00Z',
    source: {
      issue: {
        number: 124,
        title: 'Open fix',
        state: 'open',
        html_url: 'https://github.com/acme/web-app/pull/124',
        pull_request: { merged_at: null }
      }
    }
  })
  assert.equal(open?.pullRequest?.state, 'open')

  const plainReference = mapIssueEvent({
    id: 14,
    event: 'referenced',
    created_at: '2024-01-04T00:00:00Z',
    source: { issue: { number: 42, title: 'Other issue', state: 'open' } }
  })
  assert.equal(plainReference?.pullRequest, undefined)

  const commitReference = mapIssueEvent({
    id: 15,
    event: 'referenced',
    created_at: '2024-01-04T00:00:00Z',
    commit_id: 'abc123'
  })
  assert.equal(commitReference?.commitId, 'abc123')
})

test('sorts issues newest first', () => {
  const issues = [
    sampleIssue({ number: 2, createdAt: 200, updatedAt: 900 }),
    sampleIssue({ number: 3, createdAt: 300, updatedAt: 400 }),
    sampleIssue({ number: 1, createdAt: 100, updatedAt: 1000 })
  ]
  assert.deepEqual(
    sortIssuesNewest(issues).map((issue) => issue.number),
    [3, 2, 1]
  )
})

test('maps label colours to tones', () => {
  assert.equal(labelTone('d73a4a'), 'danger')
  assert.equal(labelTone('fbca04'), 'warning')
  assert.equal(labelTone('0e8a16'), 'success')
  assert.equal(labelTone('1d76db'), 'accent')
  assert.equal(labelTone('ededed'), 'neutral')
  assert.equal(labelTone('not-a-colour'), 'neutral')
})

test('turns gh failures into actionable problems', () => {
  assert.equal(problemForGhError(Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' })).code, 'gh_not_found')
  assert.equal(problemForGhError({ stderr: 'gh: run gh auth login' }).code, 'gh_auth')
  assert.equal(problemForGhError({ stderr: 'HTTP 404: Not Found' }).code, 'repo_not_found')
  assert.equal(problemForGhError({ stderr: 'HTTP 403: API rate limit exceeded' }).code, 'rate_limited')
  assert.equal(problemForGhError({ stderr: 'error connecting to api.github.com' }).code, 'network')
})

test('maps the body checklist onto list issues', () => {
  const issue = mapIssue({
    number: 7,
    title: 'Checklist',
    state: 'open',
    html_url: 'https://github.com/acme/web-app/issues/7',
    body: '- [x] one\n- [ ] two',
    labels: [{ name: '狀態：進行中', color: 'e2b84b' }]
  })
  assert.deepEqual(issue?.checklist, { done: 1, total: 2 })
  assert.equal(issue?.labels[0]?.tone, 'warning')
  const plain = mapIssue({
    number: 8,
    title: 'No checklist',
    state: 'open',
    html_url: 'https://github.com/acme/web-app/issues/8',
    body: 'Just text'
  })
  assert.equal(plain?.checklist, undefined)
})
