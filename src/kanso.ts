// Todo-style organising on top of GitHub issues (look inspired by Todo Kanso, MIT,
// https://github.com/0xskars/todo-kanso). Everything is stored in GitHub: status and priority
// are labels, a checklist is the `- [ ]` / `- [x]` lines of the issue body, and a note is an
// issue labelled 筆記. Pure helpers only, shared by the panel and the worker.
import type { GitHubIssue, IssueLabel } from './protocol'

type Tone = IssueLabel['tone']

export type TodoStatus = 'todo' | 'ready' | 'doing' | 'review' | 'done'
export type TodoPriority = 'high' | 'medium' | 'low'

export type StatusInfo = {
  name: string
  /** The GitHub label that stores it. */
  label: string
  /** GitHub label colour (hex without #). */
  color: string
  /** Orca tone for badges, buttons and borders. */
  tone: Tone
  /** Orca Box background for dots and the progress bar. */
  fill: 'muted' | Tone
}

/** Board column order. */
export const STATUS_ORDER: readonly TodoStatus[] = ['todo', 'ready', 'doing', 'review', 'done']
/** List view group order: active work first, finished last. */
export const LIST_GROUP_ORDER: readonly TodoStatus[] = ['doing', 'review', 'ready', 'todo', 'done']
/** Progress bar and legend order. */
export const PROGRESS_ORDER: readonly TodoStatus[] = ['done', 'review', 'doing', 'ready', 'todo']

export const STATUS_INFO: Record<TodoStatus, StatusInfo> = {
  todo: { name: '待辦', label: '狀態：待辦', color: '8b8f97', tone: 'neutral', fill: 'muted' },
  ready: { name: '準備好', label: '狀態：準備好', color: '6c9ce8', tone: 'neutral', fill: 'neutral' },
  doing: { name: '進行中', label: '狀態：進行中', color: 'e2b84b', tone: 'accent', fill: 'accent' },
  review: { name: '待審', label: '狀態：待審', color: 'a98be6', tone: 'warning', fill: 'warning' },
  done: { name: '完成', label: '狀態：完成', color: '5fbf88', tone: 'success', fill: 'success' }
}

export const PRIORITY_ORDER: readonly TodoPriority[] = ['high', 'medium', 'low']

export const PRIORITY_INFO: Record<
  TodoPriority,
  { name: string; label: string; color: string; tone: Tone }
> = {
  high: { name: '高', label: '優先：高', color: 'e0806c', tone: 'danger' },
  medium: { name: '中', label: '優先：中', color: 'd9a25a', tone: 'warning' },
  low: { name: '低', label: '優先：低', color: '6c9ce8', tone: 'accent' }
}

export const NOTE_LABEL = '筆記'
export const NOTE_COLOR = 'd9b45a'
export const STATUS_LABEL_DESCRIPTION = 'GitHub 待辦面板的狀態'
export const PRIORITY_LABEL_DESCRIPTION = 'GitHub 待辦面板的優先度'
export const NOTE_LABEL_DESCRIPTION = 'GitHub 待辦面板的筆記（不算進待辦進度）'

const STATUS_BY_LABEL = new Map<string, TodoStatus>(
  STATUS_ORDER.map((status) => [STATUS_INFO[status].label, status])
)
const PRIORITY_BY_LABEL = new Map<string, TodoPriority>(
  PRIORITY_ORDER.map((priority) => [PRIORITY_INFO[priority].label, priority])
)

export function isTodoStatus(value: unknown): value is TodoStatus {
  return typeof value === 'string' && (STATUS_ORDER as readonly string[]).includes(value)
}

export function isTodoPriority(value: unknown): value is TodoPriority {
  return typeof value === 'string' && (PRIORITY_ORDER as readonly string[]).includes(value)
}

type LabelledIssue = { state: 'open' | 'closed'; labels: readonly { name: string }[] }

/**
 * Closed issues are 完成. Open issues use their status label (the furthest one if several),
 * and no status label means 待辦.
 */
export function statusOf(issue: LabelledIssue): TodoStatus {
  if (issue.state === 'closed') return 'done'
  let best: TodoStatus | null = null
  for (const label of issue.labels) {
    const status = STATUS_BY_LABEL.get(label.name)
    if (status && (best === null || STATUS_ORDER.indexOf(status) > STATUS_ORDER.indexOf(best))) {
      best = status
    }
  }
  return best ?? 'todo'
}

/** The highest priority label, or null for 未定. */
export function priorityOf(issue: { labels: readonly { name: string }[] }): TodoPriority | null {
  let best: TodoPriority | null = null
  for (const label of issue.labels) {
    const priority = PRIORITY_BY_LABEL.get(label.name)
    if (
      priority &&
      (best === null || PRIORITY_ORDER.indexOf(priority) < PRIORITY_ORDER.indexOf(best))
    ) {
      best = priority
    }
  }
  return best
}

export function isNote(issue: { labels: readonly { name: string }[] }): boolean {
  return issue.labels.some((label) => label.name === NOTE_LABEL)
}

export function isStatusLabel(name: string): boolean {
  return STATUS_BY_LABEL.has(name)
}

export function isPriorityLabel(name: string): boolean {
  return PRIORITY_BY_LABEL.has(name)
}

/** Labels that are not status, priority or note labels. */
export function otherLabels<T extends { name: string }>(labels: readonly T[]): T[] {
  return labels.filter(
    (label) => !isStatusLabel(label.name) && !isPriorityLabel(label.name) && label.name !== NOTE_LABEL
  )
}

export type Checklist = { done: number; total: number }

/** Counts `- [ ]` / `- [x]` task items (also `*`, `+` and `1.`), ignoring fenced code. */
export function countChecklist(body: string | null | undefined): Checklist | null {
  if (!body) return null
  let done = 0
  let total = 0
  let fence: string | null = null
  for (const line of body.split(/\r?\n/)) {
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (fenceMatch) {
      const marker = fenceMatch[1][0]
      if (fence === null) fence = marker
      else if (fence === marker) fence = null
      continue
    }
    if (fence !== null) continue
    const item = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\](?:\s|$)/.exec(line)
    if (!item) continue
    total += 1
    if (item[1] !== ' ') done += 1
  }
  return total > 0 ? { done, total } : null
}

export type Progress = {
  total: number
  done: number
  percent: number
  counts: Record<TodoStatus, number>
}

/** Todo progress for the visible issues; notes do not count. */
export function summarizeProgress(issues: readonly LabelledIssue[]): Progress {
  const counts: Record<TodoStatus, number> = { todo: 0, ready: 0, doing: 0, review: 0, done: 0 }
  for (const issue of issues) {
    if (isNote(issue)) continue
    counts[statusOf(issue)] += 1
  }
  const total = STATUS_ORDER.reduce((sum, status) => sum + counts[status], 0)
  const done = counts.done
  return { total, done, percent: total > 0 ? Math.round((done / total) * 100) : 0, counts }
}

/** Whole-percent widths for the progress segments; zero-count statuses are left out. */
export function progressSegments(progress: Progress): { status: TodoStatus; percent: number }[] {
  if (progress.total === 0) return []
  return PROGRESS_ORDER.filter((status) => progress.counts[status] > 0).map((status) => ({
    status,
    percent: Math.max(1, Math.round((progress.counts[status] / progress.total) * 100))
  }))
}

export function groupByStatus<T extends LabelledIssue>(
  issues: readonly T[]
): Record<TodoStatus, T[]> {
  const groups: Record<TodoStatus, T[]> = { todo: [], ready: [], doing: [], review: [], done: [] }
  for (const issue of issues) groups[statusOf(issue)].push(issue)
  return groups
}

export type LabelPlan = { add: string[]; remove: string[] }

/** Which labels to add and remove so the issue carries exactly `status`'s label. */
export function statusLabelPlan(current: readonly string[], status: TodoStatus): LabelPlan {
  const target = STATUS_INFO[status].label
  return {
    add: current.includes(target) ? [] : [target],
    remove: current.filter((name) => isStatusLabel(name) && name !== target)
  }
}

/** Which labels to add and remove so the issue carries `priority` (null clears it). */
export function priorityLabelPlan(
  current: readonly string[],
  priority: TodoPriority | null
): LabelPlan {
  const target = priority ? PRIORITY_INFO[priority].label : null
  return {
    add: target && !current.includes(target) ? [target] : [],
    remove: current.filter((name) => isPriorityLabel(name) && name !== target)
  }
}

/** 完成 closes the issue; any other status reopens a closed one. */
export function stateChangeFor(
  state: 'open' | 'closed',
  status: TodoStatus
): 'close' | 'reopen' | null {
  if (status === 'done') return state === 'open' ? 'close' : null
  return state === 'closed' ? 'reopen' : null
}

/** The label colour and tone the panel and worker use for one of our labels. */
export function managedLabel(name: string): { color: string; tone: Tone; description: string } | null {
  const status = STATUS_BY_LABEL.get(name)
  if (status) {
    const info = STATUS_INFO[status]
    return { color: info.color, tone: info.tone, description: STATUS_LABEL_DESCRIPTION }
  }
  const priority = PRIORITY_BY_LABEL.get(name)
  if (priority) {
    const info = PRIORITY_INFO[priority]
    return { color: info.color, tone: info.tone, description: PRIORITY_LABEL_DESCRIPTION }
  }
  if (name === NOTE_LABEL) {
    return { color: NOTE_COLOR, tone: 'warning', description: NOTE_LABEL_DESCRIPTION }
  }
  return null
}

/** Applies a label plan to a label list, keeping order and giving new labels their tone. */
export function applyLabelPlan(labels: readonly IssueLabel[], plan: LabelPlan): IssueLabel[] {
  const next = labels.filter((label) => !plan.remove.includes(label.name))
  for (const name of plan.add) {
    if (next.some((label) => label.name === name)) continue
    next.push({ name, tone: managedLabel(name)?.tone ?? 'neutral' })
  }
  return next
}

/** An issue as it looks after a status change. */
export function withStatus<T extends GitHubIssue>(issue: T, status: TodoStatus): T {
  const change = stateChangeFor(issue.state, status)
  return {
    ...issue,
    labels: applyLabelPlan(
      issue.labels,
      statusLabelPlan(
        issue.labels.map((label) => label.name),
        status
      )
    ),
    state: change === 'close' ? 'closed' : change === 'reopen' ? 'open' : issue.state
  }
}

/** An issue as it looks after a priority change. */
export function withPriority<T extends GitHubIssue>(issue: T, priority: TodoPriority | null): T {
  return {
    ...issue,
    labels: applyLabelPlan(
      issue.labels,
      priorityLabelPlan(
        issue.labels.map((label) => label.name),
        priority
      )
    )
  }
}

export type BoardSort = 'newest' | 'priority'

/** 高 → 中 → 低 → 未定. */
function priorityRank(issue: { labels: readonly { name: string }[] }): number {
  const priority = priorityOf(issue)
  return priority ? PRIORITY_ORDER.indexOf(priority) : PRIORITY_ORDER.length
}

/**
 * The board's five columns, notes left out. `newest` keeps the given order (the worker's
 * newest-first list); `priority` sorts each column 高 → 中 → 低 → 未定 and keeps that order
 * within one priority.
 */
export function boardColumns<T extends LabelledIssue>(
  issues: readonly T[],
  sort: BoardSort
): Record<TodoStatus, T[]> {
  const groups = groupByStatus(issues.filter((issue) => !isNote(issue)))
  if (sort === 'priority') {
    for (const status of STATUS_ORDER) {
      groups[status] = groups[status]
        .map((issue, index) => ({ issue, index }))
        .sort((a, b) => priorityRank(a.issue) - priorityRank(b.issue) || a.index - b.index)
        .map((entry) => entry.issue)
    }
  }
  return groups
}

/** The neighbouring board columns, for the move buttons. */
export function neighbourStatuses(status: TodoStatus): {
  previous: TodoStatus | null
  next: TodoStatus | null
} {
  const index = STATUS_ORDER.indexOf(status)
  return {
    previous: index > 0 ? STATUS_ORDER[index - 1] : null,
    next: index < STATUS_ORDER.length - 1 ? STATUS_ORDER[index + 1] : null
  }
}
