import type {
  GitHubIssue,
  IssueComment,
  IssueDetailSnapshot,
  IssueEvent,
  IssuesSnapshot,
  RepoMeta
} from './protocol'

export function sampleIssue(overrides: Partial<GitHubIssue> = {}): GitHubIssue {
  return {
    number: 42,
    title: 'Add keyboard shortcuts for issue filters',
    state: 'open',
    url: 'https://github.com/acme/web-app/issues/42',
    author: 'alice',
    labels: [
      { name: 'enhancement', tone: 'accent' },
      { name: 'good first issue', tone: 'neutral' }
    ],
    assignees: ['alice'],
    comments: 3,
    createdAt: 1_704_067_200_000,
    updatedAt: 1_704_153_600_000,
    ...overrides
  }
}

export function sampleComment(overrides: Partial<IssueComment> = {}): IssueComment {
  return {
    id: 'comment-1',
    author: 'bob',
    body: 'Thanks for the report. I can reproduce this on my machine.',
    createdAt: 1_704_110_400_000,
    url: 'https://github.com/acme/web-app/issues/42#issuecomment-1',
    ...overrides
  }
}

export function sampleDetail(overrides: Partial<IssueDetailSnapshot> = {}): IssueDetailSnapshot {
  return {
    issue: {
      ...sampleIssue(),
      body: 'The shortcut panel closes when I press Escape. It should stay open until I press Escape again.',
      stateReason: null,
      milestone: null
    },
    comments: [sampleComment()],
    commentsHasMore: false,
    events: [
      sampleEvent({
        id: 'event-1',
        event: 'labeled',
        actor: 'alice',
        label: { name: 'enhancement', tone: 'accent' },
        createdAt: 1_704_067_260_000
      }),
      sampleEvent({
        id: 'event-2',
        event: 'assigned',
        actor: 'alice',
        assignee: 'alice',
        createdAt: 1_704_067_320_000
      }),
      sampleEvent({
        id: 'event-3',
        event: 'milestoned',
        actor: 'alice',
        milestone: 'v1.0',
        createdAt: 1_704_067_380_000
      })
    ],
    fetchedAt: 1_704_180_000_000,
    viewer: 'bob',
    ...overrides
  }
}

export function sampleEvent(overrides: Partial<IssueEvent> = {}): IssueEvent {
  return {
    id: 'event',
    event: 'labeled',
    actor: 'alice',
    createdAt: 1_704_067_200_000,
    label: null,
    assignee: null,
    milestone: null,
    stateReason: null,
    ...overrides
  }
}

export const sampleMeta: RepoMeta = {
  labels: [
    { name: 'bug', description: 'Something is broken', tone: 'danger' },
    { name: 'enhancement', description: 'New feature', tone: 'accent' },
    { name: 'question', description: 'Question', tone: 'warning' }
  ],
  milestones: [{ number: 1, title: 'v1.0', state: 'open' }],
  assignees: ['alice', 'bob']
}

export function sampleSnapshot(overrides: Partial<IssuesSnapshot> = {}): IssuesSnapshot {
  return {
    repo: {
      host: 'github.com',
      owner: 'acme',
      name: 'web-app',
      fullName: 'acme/web-app'
    },
    filter: 'open',
    issues: [
      sampleIssue(),
      sampleIssue({
        number: 38,
        title: 'Sidebar panel flickers when switching workspaces',
        state: 'closed',
        url: 'https://github.com/acme/web-app/issues/38',
        author: 'bob',
        labels: [{ name: 'bug', tone: 'danger' }],
        assignees: [],
        comments: 7,
        updatedAt: 1_704_132_000_000
      }),
      sampleIssue({
        number: 31,
        title: 'Cache the issue list for offline use',
        url: 'https://github.com/acme/web-app/issues/31',
        author: 'carol',
        labels: [{ name: 'enhancement', tone: 'accent' }],
        assignees: ['carol'],
        comments: 1,
        updatedAt: 1_704_067_200_000
      })
    ],
    fetchedAt: 1_704_180_000_000,
    hasMore: false,
    ...overrides
  }
}
