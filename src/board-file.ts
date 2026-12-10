// The full-page board is a custom editor (manifest `contributes.customEditors`), and Orca opens a
// custom editor on a file. So the worker keeps one empty placeholder file per workspace that the
// editor opens by name, kept out of git by its own folder's .gitignore. The file stays empty: the
// board's data is the GitHub issues the worker already reads. Same approach as Todo Kanso (MIT).
import { mkdir, writeFile } from 'node:fs/promises'

/** Folder, relative to the workspace root, that holds the placeholder. */
export const BOARD_DIR = '.orca-issues'
/** Exact file name the board editor opens (manifest `customEditors[].filenames`). */
export const BOARD_FILE_NAME = 'Issue 看板'
/** Path `editor.open` takes, relative to the workspace root. */
export const BOARD_PATH = `${BOARD_DIR}/${BOARD_FILE_NAME}`
const BOARD_IGNORE_TEXT =
  '# GitHub Issues 外掛：整頁看板用的空白佔位檔，不進 git。\n*\n'

/** Writes `text` only when the file does not exist yet; never overwrites. */
async function ensureFile(path: string, text: string): Promise<void> {
  try {
    await writeFile(path, text, { flag: 'wx' })
  } catch (error) {
    if ((error as { code?: string } | null)?.code !== 'EEXIST') throw error
  }
}

/** Creates `<root>/.orca-issues/{.gitignore, Issue 看板}` when missing. */
export async function ensureBoardFile(root: string): Promise<void> {
  const base = root.replace(/[\\/]+$/, '')
  const dir = `${base}/${BOARD_DIR}`
  await mkdir(dir, { recursive: true })
  await ensureFile(`${dir}/.gitignore`, BOARD_IGNORE_TEXT)
  await ensureFile(`${dir}/${BOARD_FILE_NAME}`, '')
}
