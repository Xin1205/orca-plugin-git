import { assert, test } from 'orca/testing'
import {
  boardColumns,
  countChecklist,
  groupByStatus,
  isNote,
  managedLabel,
  neighbourStatuses,
  otherLabels,
  priorityLabelPlan,
  priorityOf,
  progressSegments,
  stateChangeFor,
  statusLabelPlan,
  statusOf,
  summarizeProgress,
  withPriority,
  withStatus
} from './kanso'
import { sampleIssue } from './test-data'

const label = (name: string) => ({ name, tone: 'neutral' as const })

test('derives the status from labels and state', () => {
  assert.equal(statusOf({ state: 'open', labels: [] }), 'todo')
  assert.equal(statusOf({ state: 'open', labels: [label('bug')] }), 'todo')
  assert.equal(statusOf({ state: 'open', labels: [label('狀態：進行中')] }), 'doing')
  assert.equal(statusOf({ state: 'open', labels: [label('狀態：待審')] }), 'review')
  assert.equal(statusOf({ state: 'open', labels: [label('狀態：完成')] }), 'done')
  // Closed is always 完成, whatever label it still carries.
  assert.equal(statusOf({ state: 'closed', labels: [] }), 'done')
  assert.equal(statusOf({ state: 'closed', labels: [label('狀態：進行中')] }), 'done')
  // Two status labels: the furthest one wins.
  assert.equal(
    statusOf({ state: 'open', labels: [label('狀態：待審'), label('狀態：準備好')] }),
    'review'
  )
})

test('derives priority, notes and the remaining labels', () => {
  assert.equal(priorityOf({ labels: [] }), null)
  assert.equal(priorityOf({ labels: [label('優先：低')] }), 'low')
  assert.equal(priorityOf({ labels: [label('優先：低'), label('優先：高')] }), 'high')
  assert.equal(isNote({ labels: [label('筆記')] }), true)
  assert.equal(isNote({ labels: [label('筆記本')] }), false)
  assert.deepEqual(
    otherLabels([label('狀態：待辦'), label('優先：中'), label('筆記'), label('docs')]).map(
      (entry) => entry.name
    ),
    ['docs']
  )
})

test('counts task-list items in the body', () => {
  assert.equal(countChecklist(''), null)
  assert.equal(countChecklist(null), null)
  assert.equal(countChecklist('No tasks here.\n- plain bullet'), null)
  assert.deepEqual(countChecklist('- [ ] one\n- [x] two\n- [X] three'), { done: 2, total: 3 })
  assert.deepEqual(countChecklist('* [ ] star\r\n+ [x] plus\n  1. [ ] numbered'), {
    done: 1,
    total: 3
  })
  // Code fences and non-task brackets do not count.
  assert.deepEqual(
    countChecklist('- [x] real\n```md\n- [ ] example\n```\n- [link](https://x)\n-[ ] no space'),
    { done: 1, total: 1 }
  )
})

test('summarizes progress without notes', () => {
  const progress = summarizeProgress([
    { state: 'open', labels: [] },
    { state: 'open', labels: [label('狀態：進行中')] },
    { state: 'closed', labels: [] },
    { state: 'closed', labels: [] },
    { state: 'open', labels: [label('筆記')] }
  ])
  assert.equal(progress.total, 4)
  assert.equal(progress.done, 2)
  assert.equal(progress.percent, 50)
  assert.deepEqual(progress.counts, { todo: 1, ready: 0, doing: 1, review: 0, done: 2 })
  assert.deepEqual(progressSegments(progress), [
    { status: 'done', percent: 50 },
    { status: 'doing', percent: 25 },
    { status: 'todo', percent: 25 }
  ])
  assert.deepEqual(progressSegments(summarizeProgress([])), [])
  assert.equal(summarizeProgress([]).percent, 0)
})

test('groups issues by status in order', () => {
  const groups = groupByStatus([
    sampleIssue({ number: 1, labels: [] }),
    sampleIssue({ number: 2, labels: [label('狀態：進行中')] }),
    sampleIssue({ number: 3, state: 'closed', labels: [] })
  ])
  assert.deepEqual(groups.todo.map((issue) => issue.number), [1])
  assert.deepEqual(groups.doing.map((issue) => issue.number), [2])
  assert.deepEqual(groups.done.map((issue) => issue.number), [3])
})

test('plans the label changes for a status or priority', () => {
  assert.deepEqual(statusLabelPlan(['bug'], 'doing'), { add: ['狀態：進行中'], remove: [] })
  assert.deepEqual(statusLabelPlan(['狀態：待辦', 'bug', '狀態：待審'], 'review'), {
    add: [],
    remove: ['狀態：待辦']
  })
  assert.deepEqual(priorityLabelPlan(['優先：低'], 'high'), {
    add: ['優先：高'],
    remove: ['優先：低']
  })
  assert.deepEqual(priorityLabelPlan(['優先：中', 'docs'], null), {
    add: [],
    remove: ['優先：中']
  })
})

test('closes on 完成 and reopens when leaving it', () => {
  assert.equal(stateChangeFor('open', 'done'), 'close')
  assert.equal(stateChangeFor('closed', 'done'), null)
  assert.equal(stateChangeFor('closed', 'doing'), 'reopen')
  assert.equal(stateChangeFor('open', 'ready'), null)

  const done = withStatus(sampleIssue({ labels: [label('狀態：進行中'), label('docs')] }), 'done')
  assert.equal(done.state, 'closed')
  assert.deepEqual(
    done.labels.map((entry) => entry.name),
    ['docs', '狀態：完成']
  )
  assert.equal(done.labels[1]?.tone, 'success')
  const reopened = withStatus(done, 'todo')
  assert.equal(reopened.state, 'open')
  assert.deepEqual(
    reopened.labels.map((entry) => entry.name),
    ['docs', '狀態：待辦']
  )
  const high = withPriority(sampleIssue({ labels: [] }), 'high')
  assert.deepEqual(high.labels, [{ name: '優先：高', tone: 'danger' }])
})

test('maps managed labels to their GitHub colours', () => {
  assert.equal(managedLabel('狀態：待辦')?.color, '8b8f97')
  assert.equal(managedLabel('狀態：準備好')?.color, '6c9ce8')
  assert.equal(managedLabel('狀態：進行中')?.color, 'e2b84b')
  assert.equal(managedLabel('狀態：待審')?.color, 'a98be6')
  assert.equal(managedLabel('狀態：完成')?.color, '5fbf88')
  assert.equal(managedLabel('優先：高')?.color, 'e0806c')
  assert.equal(managedLabel('優先：中')?.color, 'd9a25a')
  assert.equal(managedLabel('優先：低')?.color, '6c9ce8')
  assert.equal(managedLabel('筆記')?.color, 'd9b45a')
  assert.equal(managedLabel('bug'), null)
  assert.deepEqual(neighbourStatuses('todo'), { previous: null, next: 'ready' })
  assert.deepEqual(neighbourStatuses('done'), { previous: 'review', next: null })
})

test('builds board columns without notes, optionally by priority', () => {
  const issue = (number: number, names: string[], state: 'open' | 'closed' = 'open') => ({
    number,
    state,
    labels: names.map(label)
  })
  const issues = [
    issue(1, []),
    issue(2, ['優先：低']),
    issue(3, ['筆記']),
    issue(4, ['優先：高']),
    issue(5, ['狀態：進行中', '優先：中']),
    issue(6, [], 'closed'),
    issue(7, ['優先：高'])
  ]
  const newest = boardColumns(issues, 'newest')
  assert.deepEqual(newest.todo.map((i) => i.number), [1, 2, 4, 7])
  assert.deepEqual(newest.doing.map((i) => i.number), [5])
  assert.deepEqual(newest.done.map((i) => i.number), [6])
  const byPriority = boardColumns(issues, 'priority')
  // 高 first (keeping their order), then 低, then 未定; the note is left out.
  assert.deepEqual(byPriority.todo.map((i) => i.number), [4, 7, 2, 1])
})
