import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { assert, test } from 'orca/testing'
import { listBranches } from './git-branches'

const execute = promisify(execFile)

test('lists local git branches with the current one first', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-branches-test-'))
  try {
    await execute('git', ['init', '-b', 'main', directory])
    await execute('git', ['-C', directory, 'config', 'user.email', 'test@example.com'])
    await execute('git', ['-C', directory, 'config', 'user.name', 'Test'])
    await execute('git', ['-C', directory, 'commit', '--allow-empty', '-m', 'Initial'])
    await execute('git', ['-C', directory, 'checkout', '-b', 'feature'])
    await execute('git', ['-C', directory, 'branch', 'alpha'])

    const result = await listBranches(directory)
    assert.equal(result.current, 'feature')
    assert.deepEqual(result.branches, ['feature', 'alpha', 'main'])
    assert.equal(result.problem, undefined)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('returns no branches for a repository without commits', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-branches-empty-'))
  try {
    await execute('git', ['init', '-b', 'main', directory])
    const result = await listBranches(directory)
    assert.deepEqual(result.branches, [])
    assert.equal(result.current, null)
    assert.equal(result.problem, undefined)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('explains when git cannot read the folder', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-branches-missing-'))
  try {
    const result = await listBranches(directory)
    assert.deepEqual(result.branches, undefined)
    assert.equal(result.problem?.code, 'branches_failed')
    assert.ok(result.problem?.message)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
