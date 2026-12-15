import { shell } from 'electron'
import { promises as fsp } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { FileEntry } from '@shared/types'

const DRIVE_PROBE_MS = 1500

async function probeDrive(root: string): Promise<FileEntry | null> {
  let timer: NodeJS.Timeout | undefined
  try {
    const ok = await Promise.race([
      fsp.access(root).then(
        () => true,
        () => false
      ),
      new Promise<boolean>((done) => {
        timer = setTimeout(() => done(false), DRIVE_PROBE_MS)
      })
    ])
    return ok ? { name: root, path: root, kind: 'dir', linkDir: false, size: 0, mtime: 0, mode: 0 } : null
  } finally {
    clearTimeout(timer)
  }
}

async function windowsDrives(): Promise<FileEntry[]> {
  const roots = Array.from({ length: 26 }, (_, i) => `${String.fromCharCode(65 + i)}:\\`)
  const found = await Promise.all(roots.map(probeDrive))
  return found.filter((d): d is FileEntry => d !== null)
}

export const localFs = {
  home: (): string => homedir(),

  async list(dir: string): Promise<FileEntry[]> {
    if (!dir && process.platform === 'win32') return windowsDrives()
    const target = dir || '/'
    const dirents = await fsp.readdir(target, { withFileTypes: true })
    const entries = await Promise.all(
      dirents.map(async (d): Promise<FileEntry | null> => {
        const path = join(target, d.name)
        try {
          const st = await fsp.lstat(path)
          const link = st.isSymbolicLink()
          const linkDir = link ? await fsp.stat(path).then((s) => s.isDirectory(), () => false) : false
          return {
            name: d.name,
            path,
            kind: link ? 'link' : st.isDirectory() ? 'dir' : 'file',
            linkDir,
            size: st.size,
            mtime: st.mtimeMs,
            mode: st.mode
          }
        } catch {
          return null
        }
      })
    )
    return entries.filter((e): e is FileEntry => e !== null)
  },

  async mkdir(path: string): Promise<void> {
    await fsp.mkdir(path)
  },

  async rename(from: string, to: string): Promise<void> {
    const caseOnly =
      (process.platform === 'win32' || process.platform === 'darwin') && resolve(from).toLowerCase() === resolve(to).toLowerCase()
    if (!caseOnly && (await fsp.lstat(to).then(() => true, () => false))) {
      throw new Error('A file with that name already exists')
    }
    await fsp.rename(from, to)
  },

  async trash(paths: string[]): Promise<void> {
    for (const path of paths) await shell.trashItem(path)
  },

  async open(path: string): Promise<void> {
    const error = await shell.openPath(path)
    if (error) throw new Error(error)
  }
}
