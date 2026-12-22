// The Beads sidebar panel: the whole board. It follows the focused worktree's project, and asks
// src/worker.ts to run bd, since the panel itself is sandboxed.
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  EmptyState,
  h,
  IconButton,
  Input,
  List,
  ListItem,
  Markdown,
  on,
  plugin,
  read,
  Row,
  Select,
  set,
  Skeleton,
  Spinner,
  Stack,
  Tab,
  Tabs,
  Text,
  Textarea,
  ui,
  update,
  type PanelContext,
} from 'orca'
import type { Issue, Link as WorktreeLink, View } from './protocol'

const VIEWS: [View, string][] = [['ready', 'Ready'], ['in_progress', 'In progress'], ['open', 'Open'], ['closed', 'Closed']]
const TYPES = ['task', 'bug', 'feature', 'chore', 'epic']

/** Project name → folder; null until the worker answers, so the panel doesn't claim there are none. */
const projects = atom<Record<string, string> | null>(null)
const project = atom('project', '', { persist: 'plugin' })
const view = atom<View>('view', 'ready', { persist: 'plugin' })
const filter = atom('')
/** The tasks on a tab, with the project and tab they're for: a card acts on its own project. */
const board = atom<{ project: string; view: View; issues: Issue[]; links: Record<string, WorktreeLink> } | null>(null)
/** Loads in flight; a spinner replaces the refresh button while any is. */
const loading = atom(0)
const error = atom('')
const note = atom('')
type Pending = { project: string; id: string; kind: 'start' | 'starting' | 'close' }
/** A card asking before it acts: Start confirms, Close takes a reason. */
const pending = atom<Pending | null>(null)
const reason = atom('')
const draft = atom('draft', { title: '', type: 'task', priority: '2', description: '' })
const newProject = atom({ dir: '', name: '' })
/** Cards showing their details. */
const expanded = atom<string[]>([])
// Orca refuses a panel tree past its size limits and keeps showing the last one it took. So a list
// shows a page at a time up to a cap, and details, which can be long, show on a few cards at once.
export const PAGE = 50
export const MAX_CARDS = 100
export const MAX_EXPANDED = 5
export const MAX_DETAILS = 10_000
/** The most cards the list shows; Show more raises it, another tab resets it. */
const limit = atom(PAGE)
/** The form open above the tabs, from the toolbar. */
const panel = atom<'new' | 'projects' | null>(null)

async function run(fn: () => Promise<unknown>) {
  set(error, '')
  try {
    await fn()
  } catch (e: any) {
    set(error, e?.message ?? String(e))
  }
}

/** Board loads started. */
let loads = 0

// `quiet` for background refreshes, so the spinner doesn't flicker every 15 seconds.
async function load(quiet = false) {
  const mine = ++loads
  const name = read(project)
  const tab = read(view)
  if (!name) return set(board, null)
  const bar = quiet ? 0 : 1
  update(loading, (n) => n + bar)
  try {
    const answer = await plugin.request('issues.list', { project: name, view: tab })
    // Drops a slow answer for a project or tab the person has left, and one that a later load,
    // say after a change, has overtaken.
    if (mine !== loads) return
    set(board, { project: name, view: tab, ...answer })
  } finally {
    update(loading, (n) => n - bar)
  }
}

// Without `want`, keeps the project selected when the list arrives, not when it was asked for: an
// add can select its project in between.
async function loadProjects(want?: string) {
  const all = await plugin.request('projects.list')
  set(projects, all)
  const names = Object.keys(all)
  const pick = want ?? read(project)
  set(project, names.includes(pick) ? pick : names[0] ?? '')
  await load()
}

const choose = (name: string) => run(() => { set(note, ''); set(project, name); return load() })
// Card actions take the card's project, not the selected one, which can change before the cards do.
const bd = (where: string, ...args: string[]) => run(async () => { await plugin.request('issues.run', { project: where, args }); await load() })

function start(where: string, id: string) {
  set(pending, { project: where, id, kind: 'starting' })
  return run(async () => {
    try {
      const { name, warning } = await plugin.request('issues.start', { project: where, id }, { timeoutMs: 120_000 })
      // Claiming moves it out of Ready, so say where it went.
      set(note, `Started ${id} in worktree ${name}. It's under In progress, with a button that takes you there.${warning ? ` (Orca said: ${warning})` : ''}`)
    } finally {
      set(pending, null)
      await load()
    }
  })
}

function closeIssue(where: string, id: string) {
  const why = read(reason).trim()
  set(pending, null)
  set(reason, '')
  return bd(where, ...(why ? ['close', id, '-r', why] : ['close', id]))
}

export function setup(ctx: PanelContext): void {
  void run(loadProjects)
  // Fires once on subscribe, then whenever focus moves: show the focused worktree's project.
  ctx.subscriptions.push(on('workspace.changed', () => run(async () => {
    const { name } = await plugin.request('projects.focused')
    if (name && name !== read(project)) await loadProjects(name)
  })))
  ctx.subscriptions.push(plugin.on('issues.changed', (e) => { if (e.project === read(project)) void run(() => load(true)) }))
  ctx.subscriptions.push(plugin.on('projects.changed', () => void run(loadProjects)))
  // ponytail: polling; bd has no change feed. Skipped while a card asks something, so it isn't redrawn under the person.
  const timer = setInterval(() => { if (read(ctx.visible) && !read(pending)) void run(() => load(true)) }, 15_000)
  ctx.signal.addEventListener('abort', () => clearInterval(timer))
}

// Collapsed, a card shows only the way to its worktree; expanded, every action.
function actions(i: Issue, open: boolean, where: string, link: WorktreeLink | undefined, ask: Pending['kind'] | null) {
  const closed = i.status === 'closed'
  if (ask === 'starting') return <Text muted>Creating worktree…</Text>
  if (ask === 'start') return (
    <Stack gap="xs">
      <Text>Claim it and start an agent in a new worktree?</Text>
      <Row gap="xs">
        <Button variant="solid" tone="accent" onPress={() => start(where, i.id)}>Start</Button>
        <Button variant="ghost" onPress={() => set(pending, null)}>Cancel</Button>
      </Row>
    </Stack>
  )
  if (ask === 'close') return (
    <Stack gap="xs">
      <Input label="Close reason (optional)" value={read(reason)} onChange={(v) => set(reason, v)} onSubmit={() => closeIssue(where, i.id)} />
      <Row gap="xs">
        <Button variant="solid" onPress={() => closeIssue(where, i.id)}>Close</Button>
        <Button variant="ghost" onPress={() => set(pending, null)}>Cancel</Button>
      </Row>
    </Stack>
  )
  return (
    <Row gap="xs" wrap>
      {link ? <Button icon="branch" variant="outline" onPress={() => run(() => plugin.request('worktrees.focus', { project: where, worktreeId: link.worktreeId }))}>{link.name}</Button> : null}
      {open && !closed && !link ? <Button icon="play" variant="solid" tone="accent" onPress={() => set(pending, { project: where, id: i.id, kind: 'start' })}>Start</Button> : null}
      {open && !closed && i.status !== 'in_progress' ? <Button variant="outline" onPress={() => bd(where, 'update', i.id, '--claim')}>Claim</Button> : null}
      {open && !closed ? <Button variant="outline" onPress={() => set(pending, { project: where, id: i.id, kind: 'close' })}>Close</Button> : null}
      {open && closed ? <Button variant="outline" onPress={() => bd(where, 'reopen', i.id)}>Reopen</Button> : null}
    </Row>
  )
}

type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
// Most to least urgent, as dot colours. accent draws white; P4's dot is muted grey.
const PRIORITY_DOTS: Tone[] = ['danger', 'warning', 'success', 'accent', 'neutral']
const STATUS_DOTS: Record<string, Tone> = { in_progress: 'warning', blocked: 'danger', closed: 'success' }

// Orca's Badge draws each tone differently (danger and accent as filled pills, warning and success
// with a dot, neutral grey), so tags are drawn by hand: one outlined pill, with an optional dot.
// Box isn't in every 1.4.247 build, and importing a component Orca lacks fails the whole panel, so
// it's made by name and falls back to a Badge.
function Pill({ dot, muted, children }: { dot?: Tone; muted?: boolean; children: string }) {
  if (!ui.has('Box')) return <Badge tone={dot ?? 'neutral'}>{children}</Badge>
  return h(
    'Box',
    { direction: 'row', gap: 'xs', paddingX: 'sm', border: true, radius: 'full', align: 'center' },
    dot ? <Text tone={dot} muted={muted} size="xs">●</Text> : null,
    <Text size="xs" weight="medium">{children}</Text>,
  )
}

function IssueCard({ issue: i, where, link }: { issue: Issue; where: string; link?: WorktreeLink }) {
  const open = read(expanded).includes(i.id)
  const p = read(pending)
  // Two projects can share task ids.
  const ask = p?.project === where && p.id === i.id ? p.kind : null
  const toggle = () => update(expanded, (ids) => (ids.includes(i.id) ? ids.filter((id) => id !== i.id) : [...ids, i.id].slice(-MAX_EXPANDED)))
  const details = ([['Description', i.description], ['Design', i.design], ['Acceptance', i.acceptance_criteria], ['Notes', i.notes]] as const)
    .filter(([, text]) => text)
    .map(([label, text]) => `**${label}**\n\n${text}`)
    .join('\n\n')
  // The tab already says open; any other status (in_review, in_qa, …) gets its own badge.
  const status = i.status === read(view) || (i.status === 'open' && read(view) === 'ready') ? null : i.status
  return (
    <Card>
      <Stack gap="xs">
        <Row gap="xs" justify="between" align="start">
          {/* The header toggles the card, as the arrow does: a press target as big as the header. */}
          <List>
            <ListItem onPress={toggle}>
              <Stack gap="xs">
                <Row gap="xs" wrap>
                  <Pill dot={PRIORITY_DOTS[i.priority] ?? 'neutral'} muted={i.priority >= 4}>{`P${i.priority}`}</Pill>
                  {i.issue_type !== 'task' ? <Pill>{i.issue_type}</Pill> : null}
                  {status ? <Pill dot={STATUS_DOTS[status] ?? 'accent'}>{status.replaceAll('_', ' ')}</Pill> : null}
                </Row>
                <Text weight="medium">{i.title}</Text>
                <Text muted size="xs">{i.id}{i.assignee ? ` · ${i.assignee}` : ''}</Text>
              </Stack>
            </ListItem>
          </List>
          <IconButton icon={open ? 'collapse' : 'expand'} label={open ? 'Hide details' : 'Show details'} variant="ghost" size="sm" onPress={toggle} />
        </Row>
        {/* Actions before details: a long description would push them out of view. */}
        {open || link || ask ? actions(i, open, where, link, ask) : null}
        {open && details ? <Markdown content={details.slice(0, MAX_DETAILS)} /> : null}
      </Stack>
    </Card>
  )
}

const EMPTY: Record<View, [string, string]> = {
  ready: ['Nothing ready', 'Every open task is blocked, claimed or done.'],
  in_progress: ['Nothing in progress', 'Start or claim a ready task and it shows here.'],
  open: ['No open tasks', 'Create one with the + button.'],
  closed: ['Nothing closed yet', 'Closed tasks show here, newest 50.'],
}

function IssueList() {
  const b = read(board)
  // Until the selected project and tab's tasks arrive, show none rather than the previous ones.
  if (!b || b.project !== read(project) || b.view !== read(view)) return <Skeleton shape="block" label="Loading tasks" />
  const list = b.issues
  const q = read(filter).toLowerCase()
  const shown = list.filter((i) => !q || `${i.id} ${i.title} ${i.assignee ?? ''}`.toLowerCase().includes(q))
  if (!list.length) return <EmptyState title={EMPTY[read(view)][0]} description={EMPTY[read(view)][1]} icon="check" />
  const n = read(limit)
  const hidden = shown.length - n
  return (
    <Stack gap="sm">
      {list.length > 5 || q ? <Input label="Filter" labelHidden type="search" placeholder={`Filter ${list.length} tasks…`} value={q} onChange={(v) => set(filter, v)} /> : null}
      {shown.length ? shown.slice(0, n).map((i) => <IssueCard key={i.id} issue={i} where={b.project} link={b.links[i.id]} />) : <Text muted>No task matches “{read(filter)}”.</Text>}
      {/* Clamped: presses on a render Orca still shows would each add a page. */}
      {hidden > 0 && n < MAX_CARDS ? <Button variant="ghost" onPress={() => update(limit, (k) => Math.min(k + PAGE, MAX_CARDS))}>{`Show ${Math.min(PAGE, hidden)} more`}</Button> : null}
      {hidden > 0 && n >= MAX_CARDS ? <Text muted>{`Showing ${n} of ${shown.length}. Filter to find the rest.`}</Text> : null}
    </Stack>
  )
}

function NewTask() {
  const d = read(draft)
  // Orca runs a handler from the render it shows, which can lag the latest: read state when called,
  // never from the render's snapshot, or one field's edit can undo another's.
  const edit = (patch: Partial<typeof d>) => update(draft, (now) => ({ ...now, ...patch }))
  const create = () => run(async () => {
    const { title, type, priority, description } = read(draft)
    if (!title.trim()) throw new Error('Give the task a title')
    const args = ['create', title.trim(), '-t', type, '-p', priority]
    if (description.trim()) args.push('-d', description.trim())
    await plugin.request('issues.run', { project: read(project), args })
    update(draft, (now) => ({ ...now, title: '', description: '' }))
    set(panel, null)
    await load()
  })
  return (
    <Card title="New task">
      <Stack gap="xs">
        <Input label="Title" value={d.title} onChange={(title) => edit({ title })} onSubmit={create} />
        <Row gap="xs">
          <Select label="Type" value={d.type} options={TYPES.map((t) => ({ value: t, label: t }))} onChange={(type) => edit({ type })} />
          <Select label="Priority" value={d.priority} options={[0, 1, 2, 3, 4].map((p) => ({ value: String(p), label: `P${p}` }))} onChange={(priority) => edit({ priority })} />
        </Row>
        <Textarea label="Description (optional)" rows={3} value={d.description} onChange={(description) => edit({ description })} onSubmit={create} />
        <Row gap="xs">
          <Button variant="solid" tone="accent" onPress={create}>Create</Button>
          <Button variant="ghost" onPress={() => set(panel, null)}>Cancel</Button>
        </Row>
      </Stack>
    </Card>
  )
}

function Projects({ all }: { all: Record<string, string> }) {
  const p = read(newProject)
  // Read when called, not from this render: see NewTask.
  const add = () => run(async () => {
    const { dir, name: given } = read(newProject)
    // Orca only passes JSON to the worker, and an `undefined` value isn't JSON: leave the key out.
    const { name } = await plugin.request('projects.add', given ? { dir, name: given } : { dir })
    set(newProject, { dir: '', name: '' })
    set(panel, null)
    await loadProjects(name)
  })
  return (
    <Card title="Projects" description="Focusing a worktree of a beads project adds it. To add one by hand, paste any folder inside it; the name defaults to its issue prefix.">
      <Stack gap="sm">
        {Object.entries(all).map(([name, dir]) => (
          <Row key={name} gap="xs" justify="between">
            <Stack gap="none">
              <Text weight="medium">{name}</Text>
              <Text muted size="xs" truncate>{dir}</Text>
            </Stack>
            <IconButton icon="delete" label={`Remove ${name}`} variant="ghost" onPress={() => run(async () => { await plugin.request('projects.remove', { name }); await loadProjects() })} />
          </Row>
        ))}
        <Input label="Project folder" placeholder="~/code/my-repo" value={p.dir} onChange={(dir) => update(newProject, (now) => ({ ...now, dir }))} onSubmit={add} />
        <Input label="Name (optional)" value={p.name} onChange={(name) => update(newProject, (now) => ({ ...now, name }))} onSubmit={add} />
        <Row gap="xs">
          <Button variant="solid" tone="accent" onPress={add}>Add project</Button>
          {Object.keys(all).length ? <Button variant="ghost" onPress={() => set(panel, null)}>Done</Button> : null}
        </Row>
      </Stack>
    </Card>
  )
}

// Sized like the refresh button it replaces, where Orca has Box (see Pill).
const spinner = () => {
  const el = <Spinner label="Loading tasks" labelHidden />
  return ui.has('Box') ? h('Box', { width: 32, height: 32, align: 'center', justify: 'center' }, el) : el
}

const togglePanel = (name: 'new' | 'projects') => update(panel, (open) => (open === name ? null : name))

export default function Panel() {
  const all = read(projects)
  const alert = read(error) ? <Callout tone="danger">{read(error)}</Callout> : null
  if (!all) return (
    <Stack gap="sm">
      {alert}
      {alert ? <Button variant="outline" onPress={() => run(loadProjects)}>Try again</Button> : <Skeleton shape="block" label="Loading projects" />}
    </Stack>
  )
  const names = Object.keys(all)
  if (!names.length) return (
    <Stack gap="sm">
      {alert}
      <EmptyState
        title="No beads projects yet"
        description="Focus a worktree of a repo that uses beads (it has a .beads folder; run bd init if not), or add one below."
        icon="database"
      />
      <Projects all={all} />
    </Stack>
  )
  return (
    <Stack gap="sm">
      <Row gap="xs" justify="between">
        <Select label="Project" labelHidden value={read(project)} options={names.map((n) => ({ value: n, label: n }))} onChange={choose} />
        <Row gap="none">
          <IconButton icon="add" label="New task" variant={read(panel) === 'new' ? 'solid' : 'ghost'} onPress={() => togglePanel('new')} />
          {/* The spinner takes the refresh button's place while a load runs, so nothing moves. */}
          {read(loading) ? spinner() : <IconButton icon="refresh" label="Refresh" variant="ghost" onPress={() => run(load)} />}
          <IconButton icon="settings" label="Projects" variant={read(panel) === 'projects' ? 'solid' : 'ghost'} onPress={() => togglePanel('projects')} />
        </Row>
      </Row>
      {alert}
      {read(note) ? <Callout tone="accent">{read(note)}</Callout> : null}
      {read(panel) === 'new' ? <NewTask /> : null}
      {read(panel) === 'projects' ? <Projects all={all} /> : null}
      <Tabs label="Tasks" value={read(view)} onChange={(v) => run(() => { set(view, v as View); set(filter, ''); set(limit, PAGE); return load() })}>
        {VIEWS.map(([value, label]) => (
          <Tab key={value} value={value} label={label}>
            {read(view) === value ? <IssueList /> : null}
          </Tab>
        ))}
      </Tabs>
    </Stack>
  )
}
