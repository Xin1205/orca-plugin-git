// The full-page board: a custom editor opened on the empty `.orca-issues/Issue 看板` placeholder.
// It never reads or writes that file; its data is the GitHub issues the plugin's worker already
// serves (`issues.list`, `issues.setStatus`, `issues.create`), so there is no second GitHub client
// here. It loads only while the tab is open and never polls: reload with 重新整理.
import {
  boardColumns,
  neighbourStatuses,
  otherLabels,
  priorityOf,
  progressSegments,
  PRIORITY_INFO,
  PROGRESS_ORDER,
  STATUS_INFO,
  STATUS_ORDER,
  statusOf,
  summarizeProgress,
  withStatus,
  type BoardSort,
  type TodoStatus
} from '../kanso'
import type { GitHubIssue, IssuesProblem, RepoRef } from '../protocol'

// Orca marks an editor loaded once it reads its document; the (empty) content is unused.
void orca.document?.get().catch(() => undefined)

const PAGE = 100
const MAX_LIMIT = 500
const SORT_KEY = 'board.sort'

const state = {
  workspaceId: undefined as string | undefined,
  repo: null as RepoRef | null,
  repoName: '',
  issues: [] as GitHubIssue[],
  hasMore: false,
  limit: PAGE,
  fetchedAt: 0,
  loading: false,
  creating: false,
  busy: new Set<number>(),
  sort: 'newest' as BoardSort,
  problem: null as string | null
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T
const els = {
  repo: $('repo'),
  updated: $('updated'),
  refresh: $<HTMLButtonElement>('refresh'),
  progress: $('progress'),
  bar: $('bar'),
  summary: $('summary'),
  legend: $('legend'),
  form: $<HTMLFormElement>('add-form'),
  add: $<HTMLInputElement>('add'),
  addButton: $<HTMLButtonElement>('add-button'),
  sort: $<HTMLSelectElement>('sort'),
  error: $('error'),
  empty: $('empty'),
  board: $('board'),
  foot: $('foot'),
  more: $<HTMLButtonElement>('more')
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: { className?: string; text?: string; attrs?: Record<string, string> } = {},
  ...children: (Node | null)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (props.className) node.className = props.className
  if (props.text !== undefined) node.textContent = props.text
  for (const [key, value] of Object.entries(props.attrs ?? {})) node.setAttribute(key, value)
  for (const child of children) if (child) node.append(child)
  return node
}

const statusColor = (status: TodoStatus) => `var(--s-${status})`

function problemText(problem: IssuesProblem | undefined, fallback: string): string {
  if (!problem) return fallback
  return problem.next ? `${problem.message} ${problem.next}` : problem.message
}

function errorText(error: unknown): string {
  const code = (error as { code?: string } | null)?.code
  if (code === 'timeout') return 'GitHub 回應逾時，請再試一次。'
  return error instanceof Error && error.message ? error.message : '發生未知錯誤，請再試一次。'
}

function showProblem(message: string | null): void {
  state.problem = message
  els.error.hidden = !message
  els.error.textContent = message ?? ''
}

function relative(at: number): string {
  if (!at) return ''
  const minutes = Math.round((Date.now() - at) / 60_000)
  if (minutes < 1) return '剛剛更新'
  if (minutes < 60) return `${minutes} 分鐘前更新`
  return `${Math.round(minutes / 60)} 小時前更新`
}

// ---------- data ----------

async function load(refresh = false): Promise<void> {
  if (state.loading) return
  state.loading = true
  renderChrome()
  try {
    if (!state.workspaceId) {
      const context = await orca.host.call('workspace.readContext').catch(() => null)
      state.workspaceId = context?.workspaceId
    }
    const response = await orca.plugin.request(
      'issues.list',
      { workspaceId: state.workspaceId, filter: 'all', sort: 'newest', limit: state.limit, refresh },
      { timeoutMs: 90_000 }
    )
    if (response.snapshot) {
      const snap = response.snapshot
      state.repo = { host: snap.repo.host, owner: snap.repo.owner, name: snap.repo.name }
      state.repoName =
        snap.repo.host === 'github.com' ? snap.repo.fullName : `${snap.repo.fullName} · ${snap.repo.host}`
      state.issues = snap.issues
      state.hasMore = snap.hasMore
      state.fetchedAt = snap.fetchedAt
    }
    showProblem(
      response.problem
        ? response.snapshot
          ? `目前顯示的是快取資料：${problemText(response.problem, '')}`
          : problemText(response.problem, '無法載入 Issue。')
        : null
    )
  } catch (error) {
    showProblem(errorText(error))
  } finally {
    state.loading = false
    render()
  }
}

async function move(number: number, status: TodoStatus): Promise<void> {
  const repo = state.repo
  const issue = state.issues.find((item) => item.number === number)
  if (!repo || !issue || state.busy.has(number) || statusOf(issue) === status) return
  const before = issue
  replaceIssue(withStatus(issue, status))
  state.busy.add(number)
  showProblem(null)
  render()
  try {
    const result = await orca.plugin.request(
      'issues.setStatus',
      { repo, number, status },
      { timeoutMs: 60_000 }
    )
    if (result.problem) {
      replaceIssue(before)
      showProblem(`無法把 #${number} 移到「${STATUS_INFO[status].name}」：${problemText(result.problem, '')}`)
    } else {
      const expected = withStatus(before, status)
      replaceIssue({
        ...expected,
        labels: result.labels ?? expected.labels,
        state: result.state ?? expected.state
      })
    }
  } catch (error) {
    replaceIssue(before)
    showProblem(`無法把 #${number} 移到「${STATUS_INFO[status].name}」：${errorText(error)}`)
  } finally {
    state.busy.delete(number)
    render()
  }
}

function replaceIssue(next: GitHubIssue): void {
  state.issues = state.issues.map((item) => (item.number === next.number ? next : item))
}

async function create(): Promise<void> {
  const title = els.add.value.trim()
  if (!title || !state.repo || state.creating) return
  state.creating = true
  showProblem(null)
  renderChrome()
  try {
    const result = await orca.plugin.request(
      'issues.create',
      { repo: state.repo, title, kind: 'todo' },
      { timeoutMs: 60_000 }
    )
    if (result.issue) {
      state.issues = [result.issue, ...state.issues.filter((i) => i.number !== result.issue!.number)]
      els.add.value = ''
    } else {
      showProblem(`無法建立待辦：${problemText(result.problem, '請再試一次。')}`)
    }
  } catch (error) {
    showProblem(`無法建立待辦：${errorText(error)}`)
  } finally {
    state.creating = false
    render()
    els.add.focus()
  }
}

async function openIssue(url: string): Promise<void> {
  try {
    const settings = await orca.settings.get().catch(() => ({}) as Record<string, unknown>)
    if (settings.openLinksIn === 'orca') {
      const result = await orca.plugin.request(
        'browser.open',
        {
          url,
          placement: settings.orcaPlacement === 'tab' ? 'tab' : 'split',
          workspaceId: state.workspaceId
        },
        { timeoutMs: 30_000 }
      )
      if (result.problem) showProblem(problemText(result.problem, '無法開啟連結。'))
      return
    }
    if (orca.shell) await orca.shell.openExternal(url)
    else await orca.host.call('shell.openExternal', { url })
  } catch (error) {
    showProblem(`無法開啟連結：${errorText(error)}`)
  }
}

// ---------- view ----------

function renderChrome(): void {
  els.repo.textContent = state.repoName
  els.updated.textContent = state.loading ? '正在載入…' : relative(state.fetchedAt)
  els.refresh.disabled = state.loading
  els.add.disabled = !state.repo || state.creating
  els.addButton.disabled = !state.repo || state.creating
  els.addButton.textContent = state.creating ? '建立中…' : '＋ 新增待辦'
  els.more.disabled = state.loading
}

function renderProgress(todos: GitHubIssue[]): void {
  const progress = summarizeProgress(todos)
  els.progress.hidden = progress.total === 0
  els.bar.replaceChildren(
    ...progressSegments(progress).map((segment) => {
      const part = el('span', { attrs: { title: `${STATUS_INFO[segment.status].name} ${progress.counts[segment.status]}` } })
      part.style.flex = `${segment.percent} 1 0`
      part.style.background = statusColor(segment.status)
      return part
    })
  )
  els.bar.setAttribute('aria-label', `完成 ${progress.percent}%`)
  els.summary.textContent = `${progress.total} 件完成 ${progress.done} 件・${progress.percent}%`
  els.legend.replaceChildren(
    ...PROGRESS_ORDER.map((status) => {
      const dot = el('span', { className: 'dot' })
      dot.style.background = statusColor(status)
      return el('span', {}, dot, document.createTextNode(`${STATUS_INFO[status].name} ${progress.counts[status]}`))
    })
  )
}

function card(issue: GitHubIssue, status: TodoStatus): HTMLElement {
  const busy = state.busy.has(issue.number)
  const node = el('article', {
    className: `card${status === 'done' ? ' done' : ''}${busy ? ' busy' : ''}`,
    attrs: {
      draggable: busy ? 'false' : 'true',
      tabindex: '0',
      'data-number': String(issue.number),
      'aria-label': `#${issue.number} ${issue.title}，狀態：${STATUS_INFO[status].name}。Alt＋左右鍵可換欄。`
    }
  })
  const title = el('button', { className: 'card-title', text: issue.title, attrs: { type: 'button', title: '在瀏覽器開啟' } })
  title.addEventListener('click', () => void openIssue(issue.url))
  node.append(title)

  const chips = el('div', { className: 'chips' })
  const priority = priorityOf(issue)
  if (priority) {
    const chip = el('span', { className: 'chip priority', text: `優先 ${PRIORITY_INFO[priority].name}` })
    chip.style.setProperty('--pc', `var(--p-${priority})`)
    chips.append(chip)
  }
  const labels = otherLabels(issue.labels)
  for (const label of labels.slice(0, 3)) chips.append(el('span', { className: 'chip', text: label.name }))
  if (labels.length > 3) chips.append(el('span', { className: 'muted', text: `+${labels.length - 3}` }))
  if (issue.checklist) {
    const complete = issue.checklist.done === issue.checklist.total
    chips.append(
      el('span', {
        className: complete ? 'check-done' : 'muted',
        text: `✓ ${issue.checklist.done}/${issue.checklist.total}`
      })
    )
  }
  if (chips.childElementCount > 0) node.append(chips)

  const { previous, next } = neighbourStatuses(status)
  const moves = el('div', { className: 'moves' })
  for (const [target, text] of [
    [previous, previous ? `← ${STATUS_INFO[previous].name}` : ''],
    [next, next ? `${STATUS_INFO[next].name} →` : '']
  ] as const) {
    if (!target) continue
    const button = el('button', {
      text,
      attrs: { type: 'button', 'aria-label': `把 #${issue.number} 移到「${STATUS_INFO[target].name}」` }
    })
    button.disabled = busy
    button.addEventListener('click', () => void move(issue.number, target))
    moves.append(button)
  }
  node.append(el('div', { className: 'card-foot' }, el('span', { text: busy ? '移動中…' : `#${issue.number}` }), moves))

  node.addEventListener('dragstart', (event) => {
    event.dataTransfer?.setData('text/plain', String(issue.number))
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
    node.classList.add('dragging')
  })
  node.addEventListener('dragend', () => node.classList.remove('dragging'))
  node.addEventListener('keydown', (event) => {
    if (!event.altKey || event.target !== node) return
    const target = event.key === 'ArrowLeft' ? previous : event.key === 'ArrowRight' ? next : null
    if (!target) return
    event.preventDefault()
    void move(issue.number, target).then(() => {
      document.querySelector<HTMLElement>(`.card[data-number="${issue.number}"]`)?.focus()
    })
  })
  return node
}

function column(status: TodoStatus, issues: GitHubIssue[]): HTMLElement {
  const dot = el('span', { className: 'dot' })
  dot.style.background = statusColor(status)
  const head = el(
    'div',
    { className: 'column-head' },
    dot,
    document.createTextNode(STATUS_INFO[status].name),
    el('span', { className: 'count', text: String(issues.length) })
  )
  const cards = el('div', { className: 'cards' })
  if (issues.length === 0) cards.append(el('div', { className: 'none', text: '把卡片拖到這裡' }))
  for (const issue of issues) cards.append(card(issue, status))
  const node = el('section', { className: 'column', attrs: { 'aria-label': STATUS_INFO[status].name } }, head, cards)
  node.style.setProperty('--status', statusColor(status))

  let depth = 0
  node.addEventListener('dragenter', (event) => {
    event.preventDefault()
    depth += 1
    node.classList.add('drop')
  })
  node.addEventListener('dragover', (event) => {
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  })
  node.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1)
    if (depth === 0) node.classList.remove('drop')
  })
  node.addEventListener('drop', (event) => {
    event.preventDefault()
    depth = 0
    node.classList.remove('drop')
    const number = Number(event.dataTransfer?.getData('text/plain'))
    if (Number.isInteger(number) && number > 0) void move(number, status)
  })
  return node
}

function render(): void {
  renderChrome()
  const todos = state.issues
  const columns = boardColumns(todos, state.sort)
  const visible = STATUS_ORDER.reduce((sum, status) => sum + columns[status].length, 0)
  renderProgress(todos)
  const waiting = state.loading && !state.repo
  els.empty.hidden = !(waiting || (state.repo && visible === 0))
  els.empty.textContent = waiting ? '正在載入 Issue…' : '還沒有待辦。用上面的「＋ 新增待辦」建立第一張卡片。'
  els.board.hidden = !state.repo
  els.board.replaceChildren(...STATUS_ORDER.map((status) => column(status, columns[status])))
  els.foot.hidden = !(state.hasMore && state.limit < MAX_LIMIT)
}

// ---------- wiring ----------

els.refresh.addEventListener('click', () => void load(true))
els.more.addEventListener('click', () => {
  state.limit = Math.min(MAX_LIMIT, state.limit + PAGE)
  void load(false)
})
els.form.addEventListener('submit', (event) => {
  event.preventDefault()
  void create()
})
els.sort.addEventListener('change', () => {
  state.sort = els.sort.value === 'priority' ? 'priority' : 'newest'
  void orca.storage.set(SORT_KEY, state.sort).catch(() => undefined)
  render()
})

void (async () => {
  const saved = await orca.storage.get(SORT_KEY).catch(() => null)
  if (saved === 'priority' || saved === 'newest') {
    state.sort = saved
    els.sort.value = saved
  }
  render()
  await load(false)
})()
