import { defineCheck } from 'orca/testing'
import { sampleSnapshot } from './test-data'

const workspace = {
  workspaceId: 'w1',
  branch: 'main',
  displayName: 'main',
  terminals: []
}

export default defineCheck({
  populated: {
    results: { 'workspace.readContext': workspace },
    requests: { 'issues.list': { snapshot: sampleSnapshot() } }
  },
  empty: {
    results: { 'workspace.readContext': workspace },
    requests: { 'issues.list': { snapshot: sampleSnapshot({ issues: [] }) } }
  },
  'no-repo': {
    results: { 'workspace.readContext': workspace },
    requests: {
      'issues.list': {
        problem: {
          code: 'no_github_repo',
          message: 'This workspace is not linked to a GitHub repository.',
          next: 'Open a GitHub project, or add a GitHub remote to this checkout.'
        }
      }
    }
  },
  stale: {
    results: { 'workspace.readContext': workspace },
    requests: {
      'issues.list': {
        snapshot: sampleSnapshot({ stale: true }),
        problem: { code: 'network', message: 'Could not reach GitHub.' }
      }
    }
  }
})
