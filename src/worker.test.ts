// `orca plugin test .` runs this in Node, with a fake `bd` first on PATH that knows one beads
// project. A shell script: the plugin supports macOS and Linux only.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mountWorker, test } from 'orca/testing'

const scratch = mkdtempSync(join(tmpdir(), 'beads-worker-'))
const root = join(scratch, 'web-app')
mkdirSync(join(root, '.beads'), { recursive: true })
const bin = join(scratch, 'bin')
mkdirSync(bin)
// Answers `bd -C <dir> where --json` for a folder holding .beads; fails on anything else.
writeFileSync(join(bin, 'bd'), `#!/bin/sh
[ "$1 $3 $4" = "-C where --json" ] || { echo "unexpected: bd $*" >&2; exit 2; }
if [ -d "$2/.beads" ]; then printf '{"path":"%s/.beads","prefix":"web"}' "$2"; else echo "no beads database found" >&2; exit 1; fi
`)
chmodSync(join(bin, 'bd'), 0o755)
// The worker reads PATH when it loads, so it's imported after this.
process.env.PATH = `${bin}:${process.env.PATH}`
const worker = await import('./worker')
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }))

const changes = (w: { posts: readonly { event: string }[] }) => w.posts.filter((p) => p.event === 'projects.changed').length

test('adds a project named by its prefix or by hand, and tells open panels', async () => {
  const w = await mountWorker(worker)
  assert.deepEqual(await w.request('projects.add', { dir: `  ${root}  ` }), { name: 'web' })
  assert.deepEqual(await w.request('projects.add', { dir: root, name: ' mine ' }), { name: 'mine' })
  assert.deepEqual(await w.request('projects.list'), { web: root, mine: root })
  assert.equal(changes(w), 2)
})

test('refuses a taken name and an empty folder, and tells no one', async () => {
  const w = await mountWorker(worker)
  await w.request('projects.add', { dir: root })
  await assert.rejects(w.request('projects.add', { dir: root }), /A project named "web" already exists/)
  await assert.rejects(w.request('projects.add', { dir: '  ' }), /Paste a folder inside the beads project/)
  assert.equal(changes(w), 1)
})

test('removes a project and tells open panels', async () => {
  const w = await mountWorker(worker)
  await w.request('projects.add', { dir: root })
  await w.request('projects.remove', { name: 'web' })
  assert.deepEqual(await w.request('projects.list'), {})
  assert.equal(changes(w), 2)
})
