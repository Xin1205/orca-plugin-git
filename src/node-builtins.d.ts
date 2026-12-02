// The plugin type set (`.orca/types`) has no Node typings, but a trusted-worker plugin runs as
// real Node. Shorthand ambient declarations keep `tsc -p .` green without pulling @types/node
// into the folder; the runtime resolves the real modules.
declare module 'node:child_process'
declare module 'node:fs'
declare module 'node:fs/promises'
declare module 'node:os'
declare module 'node:path'
declare module 'node:util'

/** The trusted worker runs as real Node; only what the sources touch needs a shape. */
declare const process: {
  env: Record<string, string | undefined>
  platform: string
}
