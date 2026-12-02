import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { IssueActionResult, IssuesProblem } from './protocol'

const execute = promisify(execFile)

function problem(code: string, message: string, next?: string): IssueActionResult {
  return { problem: { code, message, next } }
}

async function executable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

async function findOrcaCli(): Promise<string | null> {
  const configured = process.env.ORCA_CLI_COMMAND?.trim()
  const candidates = [
    ...(configured ? [configured] : []),
    '/Applications/Orca.app/Contents/Resources/bin/orca',
    join(homedir(), '.local/bin/orca'),
    join(homedir(), '.config/orca/cli/bin/orca')
  ]
  for (const candidate of candidates) {
    if (await executable(candidate)) return candidate
  }
  // Fall back to PATH; execFile reports ENOENT if it is absent.
  return process.platform === 'win32' ? 'orca.exe' : 'orca'
}

export async function openInOrcaBrowser(
  url: string,
  placement: 'split' | 'tab',
  worktreePath?: string
): Promise<IssueActionResult> {
  if (!/^https?:\/\//i.test(url)) {
    return problem('invalid_url', 'That link is not an http(s) URL.')
  }

  const cli = await findOrcaCli()
  if (!cli) {
    return problem(
      'orca_cli_missing',
      'Orca CLI was not found.',
      'Open Orca normally and try again.'
    )
  }

  const args = ['tab', 'create', '--url', url]
  if (worktreePath) args.push('--worktree', `path:${worktreePath}`)
  if (placement === 'split') args.push('--split', 'right')
  args.push('--focus')

  try {
    await execute(cli, args, {
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
      env: process.env
    })
    return { ok: true }
  } catch (error) {
    const value = error as {
      code?: unknown
      stderr?: unknown
      stdout?: unknown
      message?: unknown
    }
    if (value?.code === 'ENOENT') {
      return problem(
        'orca_cli_missing',
        'Orca CLI was not found.',
        'Open Orca normally and try again.'
      )
    }
    const output = [value?.stderr, value?.stdout, value?.message]
      .filter((part): part is string => typeof part === 'string')
      .join('\n')
      .trim()
    const line = output.split(/\r?\n/).map((part) => part.trim()).find(Boolean)
    return problem(
      'orca_browser_failed',
      line || 'Could not open the Orca browser.',
      'Check that Orca is running and try again.'
    )
  }
}
