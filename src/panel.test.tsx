// `orca plugin test .` runs this in Node with the runtime Orca uses; the requests stand in for src/worker.ts.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { Issue, Link, View } from './protocol'

const shipIt: Issue = { id: 'web-1', title: 'Ship it', status: 'open', priority: 1, issue_type: 'task' }
/** `count` open tasks, titled `Task 0` on. */
const tasks = (count: number, more: Partial<Issue> = {}): Issue[] =>
  Array.from({ length: count }, (_, n) => ({ id: `bd-${n}`, title: `Task ${n}`, status: 'open', priority: 2, issue_type: 'task', ...more }))
/** One project, `web`, listing `issues` on every tab. */
const oneProject = (issues: Issue[]) => mockHost({ requests: { 'projects.list': { web: '/w' }, 'issues.list': { issues, links: {} } } })

test('follows the focused project, and closes a task with a reason', async (t) => {
  const runs: string[][] = []
  const ready = [{ id: 'bd-1', title: 'Ship it', status: 'open', priority: 1, issue_type: 'task' }]
  const host = mockHost({
    requests: {
      'projects.list': { web: '/w', api: '/a' },
      'projects.focused': { name: 'api' },
      'issues.list': ({ project }) => ({ issues: project === 'api' ? ready : [], links: {} }),
      'issues.run': ({ args }) => (runs.push(args), { ok: true }),
    },
  })
  const view = await mount(panel, { host })
  // Unmount even when an assertion fails: the panel's refresh timer would keep Node running.
  t.after(() => view.unmount())
  await view.emit('workspace.changed', { context: { branch: 'main', displayName: 'api', terminals: [] } })
  assert.equal(view.valueOf({ label: 'Project' }), 'api')

  await view.press({ label: 'Show details' })
  await view.press({ text: 'Close' })
  await view.type({ label: 'Close reason (optional)' }, 'done', { submit: true })
  assert.deepEqual(runs, [['close', 'bd-1', '-r', 'done']])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('adds a project by hand, with and without a name', async (t) => {
  const added: unknown[] = []
  const host = mockHost({ requests: { 'projects.list': {}, 'projects.add': (input) => (added.push(input), { name: 'x' }) } })
  const view = await mount(panel, { host })
  t.after(() => view.unmount())
  await view.type({ label: 'Project folder' }, '~/code/web-app')
  await view.type({ label: 'Name (optional)' }, 'web')
  await view.press({ text: 'Add project' })
  await view.type({ label: 'Project folder' }, '~/code/api')
  await view.press({ text: 'Add project' })
  assert.deepEqual(added, [{ dir: '~/code/web-app', name: 'web' }, { dir: '~/code/api' }])
  assert.deepEqual(view.errors, [])
})

test('picks up a project added somewhere else', async (t) => {
  let all: Record<string, string> = {}
  const host = mockHost({ requests: { 'projects.list': () => all, 'issues.list': { issues: [], links: {} } } })
  const view = await mount(panel, { host })
  t.after(() => view.unmount())
  // Another panel adds it; the worker posts the change.
  all = { web: '~/code/web-app' }
  await view.post('projects.changed', {})
  assert.equal(view.valueOf({ label: 'Project' }), 'web')
})

test("after switching projects, the last project's cards are gone even when the new one fails to load", async (t) => {
  const host = mockHost({
    requests: {
      'projects.list': { web: '/w', api: '/a' },
      'issues.list': ({ project }) => {
        if (project === 'api') throw new Error('bd is busy')
        return { issues: [shipIt], links: {} }
      },
    },
  })
  const view = await mount(panel, { host })
  t.after(() => view.unmount())
  assert.ok(view.find({ text: 'Ship it' }))
  await view.select({ label: 'Project' }, 'api')
  assert.equal(view.find({ text: 'Ship it' }), null)
})

test("after switching tabs, the last tab's cards are gone even when the new one fails to load", async (t) => {
  const host = mockHost({
    requests: {
      'projects.list': { web: '/w' },
      'issues.list': ({ view: tab }) => {
        if (tab === 'closed') throw new Error('bd is busy')
        return { issues: [shipIt], links: {} }
      },
    },
  })
  const view = await mount(panel, { host })
  t.after(() => view.unmount())
  await view.select({ label: 'Tasks' }, 'closed')
  assert.equal(view.find({ text: 'Ship it' }), null)
})

test("a slow answer for a project the person has left doesn't replace the one they're on", async (t) => {
  let webLoads = 0
  const host = mockHost({
    requests: {
      'projects.list': { web: '/w', api: '/a' },
      'projects.focused': { name: 'api' },
      'issues.list': async ({ project }) => {
        if (project === 'web' && ++webLoads > 1) await new Promise((resolve) => setTimeout(resolve, 100))
        return { issues: [{ id: `${project}-1`, title: `Ship ${project}`, status: 'open', priority: 1, issue_type: 'task' }], links: {} }
      },
    },
  })
  const view = await mount(panel, { host })
  t.after(() => view.unmount())
  // A refresh of web is slow; focus moves to api while it runs, and api answers first.
  const refreshing = view.post('issues.changed', { project: 'web' })
  await view.emit('workspace.changed', { context: null })
  await refreshing
  await view.settled()
  assert.equal(view.valueOf({ label: 'Project' }), 'api')
  assert.ok(view.find({ text: 'Ship api' }))
})

test("a slow answer for a tab the person has left doesn't replace the one they're on", async (t) => {
  let readyLoads = 0
  const host = mockHost({
    requests: {
      'projects.list': { web: '/w' },
      'issues.list': async ({ view: tab }) => {
        if (tab === 'ready' && ++readyLoads > 1) await new Promise((resolve) => setTimeout(resolve, 100))
        return { issues: [{ id: `web-${tab}`, title: `A ${tab} task`, status: 'open', priority: 1, issue_type: 'task' }], links: {} }
      },
    },
  })
  const view = await mount(panel, { host })
  t.after(() => view.unmount())
  // A refresh of Ready is slow; the person moves to Closed while it runs, and Closed answers first.
  const refreshing = view.post('issues.changed', { project: 'web' })
  await view.select({ label: 'Tasks' }, 'closed')
  await refreshing
  await view.settled()
  assert.ok(view.find({ text: 'A closed task' }))
})

test('the projects form opens from the toolbar and removes a project', async (t) => {
  let all: Record<string, string> = { web: '~/code/web-app', api: '~/code/api' }
  const host = mockHost({
    requests: {
      'projects.list': () => all,
      'projects.remove': ({ name }) => ((all = Object.fromEntries(Object.entries(all).filter(([n]) => n !== name))), { ok: true }),
      'issues.list': { issues: [], links: {} },
    },
  })
  const view = await mount(panel, { host })
  t.after(() => view.unmount())
  assert.equal(view.find({ label: 'Project folder' }), null)
  await view.press({ label: 'Projects' })
  assert.ok(view.find({ text: '~/code/api' }))
  await view.press({ label: 'Remove api' })
  assert.equal(view.find({ text: '~/code/api' }), null)
  assert.ok(view.find({ text: '~/code/web-app' }))
  await view.press({ text: 'Done' })
  assert.equal(view.find({ label: 'Project folder' }), null)
})

test('a refresh that answers after a newer one is dropped', async (t) => {
  let calls = 0
  const host = mockHost({
    requests: {
      'projects.list': { web: '/w' },
      'issues.list': async () => {
        const n = ++calls
        // The second load, a background refresh, answers last, with what it read before the change.
        if (n === 2) await new Promise((resolve) => setTimeout(resolve, 100))
        return { issues: [{ id: 'web-1', title: n === 3 ? 'After the change' : 'Before the change', status: 'open', priority: 1, issue_type: 'task' }], links: {} }
      },
    },
  })
  const view = await mount(panel, { host })
  t.after(() => view.unmount())
  const polling = view.post('issues.changed', { project: 'web' })
  await view.press({ label: 'Refresh' })
  await polling
  await view.settled()
  assert.ok(view.find({ text: 'After the change' }))
})

test('when projects fail to load, the panel says why rather than that there are none, and can retry', async (t) => {
  let up = false
  const host = mockHost({
    requests: {
      'projects.list': () => {
        if (!up) throw new Error('the worker is starting')
        return { web: '/w' }
      },
      'issues.list': { issues: [shipIt], links: {} },
    },
  })
  const view = await mount(panel, { host })
  t.after(() => view.unmount())
  assert.equal(view.find({ label: 'No beads projects yet' }), null)
  assert.ok(view.find({ text: 'the worker is starting' }))
  up = true
  await view.press({ text: 'Try again' })
  assert.ok(view.find({ text: 'Ship it' }))
})

test('with no projects, shows how to add one, and no error', async (t) => {
  const host = mockHost({ requests: { 'projects.list': {} } })
  const view = await mount(panel, { host })
  t.after(() => view.unmount())
  assert.ok(view.find({ label: 'No beads projects yet' }))
  assert.equal(view.find({ type: 'Callout' }), null)
  assert.deepEqual(view.errors, [])
})

test('creates a task from the form, trimmed, then clears it', async (t) => {
  const runs: unknown[] = []
  const host = mockHost({
    requests: {
      'projects.list': { web: '/w' },
      'issues.list': { issues: [], links: {} },
      'issues.run': ({ project, args }) => (runs.push([project, ...args]), { ok: true }),
    },
  })
  const view = await mount(panel, { host })
  t.after(() => view.unmount())

  await view.press({ label: 'New task' })
  await view.press({ text: 'Create' })
  assert.ok(view.find({ text: 'Give the task a title' }))
  await view.type({ label: 'Title' }, '   ')
  await view.press({ text: 'Create' })
  assert.deepEqual(runs, [])

  await view.type({ label: 'Title' }, '  Ship it  ', { replace: true })
  await view.select({ label: 'Type' }, 'bug')
  await view.select({ label: 'Priority' }, '1')
  await view.type({ label: 'Description (optional)' }, ' Do it ')
  await view.press({ text: 'Create' })
  assert.equal(view.find({ label: 'Title' }), null)

  // The type and priority stay for the next task; the text doesn't.
  await view.press({ label: 'New task' })
  assert.equal(view.valueOf({ label: 'Title' }), '')
  assert.equal(view.valueOf({ label: 'Description (optional)' }), '')
  assert.equal(view.valueOf({ label: 'Type' }), 'bug')
  await view.type({ label: 'Title' }, 'Tidy up')
  await view.type({ label: 'Description (optional)' }, '  ')
  await view.press({ text: 'Create' })
  assert.deepEqual(runs, [
    ['web', 'create', 'Ship it', '-t', 'bug', '-p', '1', '-d', 'Do it'],
    ['web', 'create', 'Tidy up', '-t', 'bug', '-p', '1'],
  ])
})

test("a card's actions suit its status", async (t) => {
  const runs: unknown[] = []
  const starts: unknown[] = []
  const focused: unknown[] = []
  // Orca's tsconfig targets ES2022, which has no Promise.withResolvers.
  let started = () => {}
  const starting = new Promise<void>((resolve) => { started = resolve })
  const tabs: Partial<Record<View, { issues: Issue[]; links: Record<string, Link> }>> = {
    ready: { issues: [shipIt], links: {} },
    in_progress: {
      issues: [{ id: 'web-2', title: 'Fix it', status: 'in_progress', priority: 1, issue_type: 'bug' }],
      links: { 'web-2': { worktreeId: 'wt-2', name: 'web-2-tree' } },
    },
    closed: { issues: [{ id: 'web-3', title: 'Done it', status: 'closed', priority: 1, issue_type: 'task' }], links: {} },
  }
  const host = mockHost({
    requests: {
      'projects.list': { web: '/w' },
      'issues.list': ({ view: tab }) => tabs[tab] ?? { issues: [], links: {} },
      'issues.run': ({ project, args }) => (runs.push([project, ...args]), { ok: true }),
      'issues.start': async ({ project, id }) => (starts.push([project, id]), await starting, { name: 'web-1-tree' }),
      'worktrees.focus': ({ project, worktreeId }) => (focused.push([project, worktreeId]), { ok: true }),
    },
  })
  const view = await mount(panel, { host })
  t.after(() => view.unmount())
  const shows = (...texts: string[]) => texts.filter((text) => view.find({ role: 'button', text }))

  // Ready: collapsed shows nothing to do; expanded, everything an open task allows.
  assert.deepEqual(shows('Start', 'Claim', 'Close', 'Reopen'), [])
  await view.press({ label: 'Show details' })
  assert.deepEqual(shows('Start', 'Claim', 'Close', 'Reopen'), ['Start', 'Claim', 'Close'])
  await view.press({ text: 'Claim' })
  await view.press({ text: 'Close' })
  await view.press({ role: 'button', text: 'Close' })
  await view.press({ text: 'Start' })
  assert.ok(view.find({ text: 'Claim it and start an agent in a new worktree?' }))
  await view.press({ text: 'Cancel' })
  assert.equal(view.find({ text: 'Claim it and start an agent in a new worktree?' }), null)
  await view.press({ text: 'Start' })
  const confirming = view.press({ text: 'Start' })
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.ok(view.find({ text: 'Creating worktree…' }))
  started()
  await confirming
  assert.ok(view.find({ text: /^Started web-1 in worktree web-1-tree\./ }))
  // Creating a worktree and launching an agent outlasts a request's default timeout.
  const startCall = host.calls.find((c) => JSON.stringify(c.params).includes('"issues.start"'))
  assert.ok(JSON.stringify(startCall?.params).includes('"timeoutMs":120000'), JSON.stringify(startCall))
  assert.deepEqual(runs, [['web', 'update', 'web-1', '--claim'], ['web', 'close', 'web-1']])
  assert.deepEqual(starts, [['web', 'web-1']])

  // In progress, with a worktree: the way there even collapsed; no Start or Claim.
  await view.select({ label: 'Tasks' }, 'in_progress')
  assert.deepEqual(shows('web-2-tree', 'Start', 'Claim', 'Close', 'Reopen'), ['web-2-tree'])
  await view.press({ text: 'web-2-tree' })
  assert.deepEqual(focused, [['web', 'wt-2']])
  await view.press({ label: 'Show details' })
  assert.deepEqual(shows('Start', 'Claim', 'Close', 'Reopen'), ['Close'])

  // Closed: only Reopen, and only expanded.
  await view.select({ label: 'Tasks' }, 'closed')
  assert.deepEqual(shows('Start', 'Claim', 'Close', 'Reopen'), [])
  await view.press({ label: 'Show details' })
  assert.deepEqual(shows('Start', 'Claim', 'Close', 'Reopen'), ['Reopen'])
  await view.press({ text: 'Reopen' })
  assert.deepEqual(runs.at(-1), ['web', 'reopen', 'web-3'])
  await view.press({ label: 'Hide details' })
  assert.deepEqual(shows('Reopen'), [])
})

test('a confirmation shows on its own card only, and hiding one card leaves the other open', async (t) => {
  const view = await mount(panel, { host: oneProject(tasks(2)) })
  t.after(() => view.unmount())
  for (const show of view.findAll({ label: 'Show details' })) await view.press(show)
  await view.press(view.findAll({ role: 'button', text: 'Close' })[0])
  assert.equal(view.findAll({ label: 'Close reason (optional)' }).length, 1)
  await view.press(view.findAll({ label: 'Hide details' })[0])
  assert.equal(view.findAll({ label: 'Hide details' }).length, 1)
})

test("a card's header shows its priority, type, status and assignee", async (t) => {
  const issues = [
    { id: 'web-a', title: 'Urgent', status: 'open', priority: 0, issue_type: 'task', assignee: 'sam' },
    { id: 'web-b', title: 'Someday', status: 'in_review', priority: 4, issue_type: 'bug' },
    { id: 'web-c', title: 'Odd', status: 'blocked', priority: 9, issue_type: 'task' },
  ]
  const view = await mount(panel, { host: oneProject(issues) })
  t.after(() => view.unmount())
  assert.deepEqual(view.findAll({ text: /^P\d$/ }).map((e) => e.text), ['P0', 'P4', 'P9'])
  // A task's type goes without saying; the Ready tab's own status too.
  assert.deepEqual(view.findAll({ text: /^(task|bug|open|in review|blocked)$/ }).map((e) => e.text), ['bug', 'in review', 'blocked'])
  assert.deepEqual(
    view.findAll({ text: '●' }).map((e) => [e.props.tone, e.props.muted ?? false]),
    [['danger', false], ['neutral', true], ['accent', false], ['neutral', true], ['danger', false]],
  )
  assert.ok(view.find({ text: 'web-a · sam' }))
  assert.ok(view.find({ text: 'web-b' }))
})

test("pressing a card's header opens it, and pressing it again closes it", async (t) => {
  const view = await mount(panel, { host: oneProject(tasks(2)) })
  t.after(() => view.unmount())
  const header = (title: string) => view.find({ type: 'ListItem', text: new RegExp(title) })!
  await view.press(header('Task 0'))
  await view.press(header('Task 1'))
  assert.equal(view.findAll({ label: 'Hide details' }).length, 2)
  await view.press(header('Task 0'))
  assert.equal(view.findAll({ label: 'Hide details' }).length, 1)
  assert.ok(view.find({ role: 'button', text: 'Claim' }))
})

// Orca refuses a tree past its size limits and keeps the last one it took.
test('a long list pages up to a cap that Orca can draw, back to a page on another tab, and filtering finds past it', async (t) => {
  const total = panel.MAX_CARDS * 2
  const view = await mount(panel, { host: oneProject(tasks(total)) })
  t.after(() => view.unmount())
  assert.equal(view.findAll({ text: /^Task \d+$/ }).length, panel.PAGE)
  assert.equal(view.find({ text: /^Showing/ }), null)

  while (view.find({ text: /^Show \d+ more/ })) await view.press({ text: /^Show \d+ more/ })
  assert.equal(view.findAll({ text: /^Task \d+$/ }).length, panel.MAX_CARDS)
  assert.ok(view.find({ text: `Showing ${panel.MAX_CARDS} of ${total}. Filter to find the rest.` }))
  assert.deepEqual(view.errors, [])

  await view.select({ label: 'Tasks' }, 'open')
  assert.equal(view.findAll({ text: /^Task \d+$/ }).length, panel.PAGE)

  await view.type({ label: 'Filter' }, `Task ${total - 1}`)
  assert.ok(view.find({ text: `Task ${total - 1}` }))
})

test('the last page says how many are left, and a list that fits has no paging', async () => {
  for (const [total, label] of [[panel.PAGE + 1, 'Show 1 more'], [panel.PAGE, null], [panel.MAX_CARDS, `Show ${panel.PAGE} more`], [3, null]] as const) {
    const view = await mount(panel, { host: oneProject(tasks(total)) })
    // Unmounted even when an assertion fails: the refresh timer would keep Node running.
    try {
      assert.equal(view.find({ text: /^Show \d+ more/ })?.text ?? null, label)
      while (view.find({ text: /^Show \d+ more/ })) await view.press({ text: /^Show \d+ more/ })
      assert.equal(view.findAll({ text: /^Task \d+$/ }).length, total)
      assert.equal(view.find({ text: /^Showing/ }), null)
    } finally {
      await view.unmount()
    }
  }
})

test('long details show on a few cards at once, cut short', async (t) => {
  const description = 'Lorem ipsum dolor sit amet. '.repeat(3000)
  const view = await mount(panel, { host: oneProject(tasks(panel.PAGE, { description })) })
  t.after(() => view.unmount())
  await view.press(view.findAll({ label: 'Show details' })[0])
  const content = String(view.find({ type: 'Markdown' })?.props.content)
  assert.ok(content.startsWith('**Description**\n\nLorem ipsum'))
  assert.equal(content.length, panel.MAX_DETAILS)
  for (const show of view.findAll({ label: 'Show details' })) await view.press(show)
  assert.equal(view.findAll({ label: 'Hide details' }).length, panel.MAX_EXPANDED)
  assert.deepEqual(view.errors, [])
})
