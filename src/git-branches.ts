import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { BranchListResponse, IssuesProblem } from './protocol'

const execute = promisify(execFile)

async function git(path: string, args: string[]): Promise<string> {
  const { stdout } = await execute('git', ['-C', path, ...args], {
    encoding: 'utf8',
    timeout: 15_000,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true,
    env: process.env
  })
  return stdout.trim()
}

function branchProblem(error: unknown): IssuesProblem {
  const value = error as {
    code?: unknown
    stderr?: unknown
    message?: unknown
  }
  if (value?.code === 'ENOENT') {
    return {
      code: 'git_missing',
      message: '找不到 Git。',
      next: '請安裝 Git 後重新開啟表單。'
    }
  }
  const output = [value?.stderr, value?.message]
    .filter((part): part is string => typeof part === 'string')
    .join('\n')
    .trim()
  const line = output.split(/\r?\n/).map((part) => part.trim()).find(Boolean)
  return {
    code: 'branches_failed',
    message: line || '無法讀取分支清單。',
    next: '請改為手動輸入基底分支。'
  }
}

export async function listBranches(path: string): Promise<BranchListResponse> {
  try {
    const branchOutput = await git(path, [
      'for-each-ref',
      '--format=%(refname:short)',
      'refs/heads'
    ])
    const currentOutput = await git(path, [
      'symbolic-ref',
      '--quiet',
      '--short',
      'HEAD'
    ]).catch(() => '')
    const branches = [
      ...new Set(
        branchOutput
          .split(/\r?\n/)
          .map((branch) => branch.trim())
          .filter(Boolean)
      )
    ]
    const current = currentOutput && branches.includes(currentOutput) ? currentOutput : null
    branches.sort((a, b) => {
      if (a === current) return -1
      if (b === current) return 1
      return a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })
    })

    return { branches, current }
  } catch (error) {
    return { problem: branchProblem(error) }
  }
}
