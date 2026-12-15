import { FOLDER_COLORS } from '@shared/defaults'
import type {
  ConnectTarget,
  CustomTheme,
  DbChange,
  DbKey,
  DbPageRequest,
  DbValue,
  DockerAction,
  DockerCommand,
  FolderColor,
  Host,
  Identity,
  KeyGenRequest,
  KeyGenType,
  KeyImportRequest,
  KnownHost,
  LocalState,
  PaneDir,
  PaneTree,
  PasskeyEnrollment,
  PromptResponse,
  SavedTab,
  Settings,
  Snippet,
  SshKey
} from '@shared/types'

// Everything arriving over IPC or from another device through sync is checked here before it is used or stored.

export class InvalidInput extends Error {}

const fail = (what: string): never => {
  throw new InvalidInput(`Invalid ${what}`)
}

const TIME_MAX = 8.64e15
const CONTROL = /[\x00-\x1f\x7f]/

export function text(v: unknown, what: string, max = 4096): string {
  return typeof v === 'string' && v.length <= max ? v : fail(what)
}

// single-line values end up in .rdp files, host key ids and shell commands, where a line break changes meaning
export function line(v: unknown, what: string, max = 1024): string {
  const s = text(v, what, max)
  return CONTROL.test(s) ? fail(what) : s
}

// remote file names may legally contain line breaks, but never NUL
export function path(v: unknown, what = 'path'): string {
  const s = text(v, what, 32767)
  return s.includes('\0') ? fail(what) : s
}

export function int(v: unknown, what: string, min: number, max: number): number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max ? v : fail(what)
}

export function num(v: unknown, what: string, min: number, max: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : fail(what)
}

export function bool(v: unknown, what: string): boolean {
  return typeof v === 'boolean' ? v : fail(what)
}

export function oneOf<T extends string>(v: unknown, what: string, options: readonly T[]): T {
  return typeof v === 'string' && (options as readonly string[]).includes(v) ? (v as T) : fail(what)
}

export function list<T>(v: unknown, what: string, max: number, item: (x: unknown) => T): T[] {
  return Array.isArray(v) && v.length <= max ? v.map(item) : fail(what)
}

function obj(v: unknown, what: string): Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : fail(what)
}

function record<T>(v: unknown, what: string, max: number, key: (k: string) => string, value: (x: unknown) => T): Record<string, T> {
  const entries = Object.entries(obj(v, what))
  if (entries.length > max) fail(what)
  return Object.fromEntries(entries.map(([k, x]) => [key(k), value(x)]))
}

export const id = (v: unknown, what = 'id'): string => line(v, what, 128)
const time = (v: unknown): number => int(v, 'date', 0, TIME_MAX)

const address = (v: unknown): string => {
  const s = line(v, 'address', 255).trim()
  return s && !/\s/.test(s) ? s : fail('address')
}

export function cleanHost(v: unknown): Host {
  const h = obj(v, 'host')
  const host: Host = {
    id: id(h.id ?? '', 'host id'),
    kind: oneOf(h.kind ?? 'ssh', 'host kind', ['ssh', 'rdp']),
    label: line(h.label ?? '', 'label', 256),
    address: address(h.address),
    port: int(h.port, 'port', 1, 65535),
    group: line(h.group ?? '', 'group', 128),
    username: line(h.username ?? '', 'username', 256),
    password: text(h.password ?? '', 'password'),
    keyId: id(h.keyId ?? '', 'key'),
    identityId: id(h.identityId ?? '', 'identity'),
    useAgent: bool(h.useAgent ?? false, 'agent setting'),
    agentForward: bool(h.agentForward ?? false, 'agent forwarding setting'),
    legacyAlgorithms: bool(h.legacyAlgorithms ?? false, 'legacy algorithms setting'),
    jumpHostId: id(h.jumpHostId ?? '', 'jump host'),
    tags: [...new Set(list(h.tags ?? [], 'tags', 64, (t) => line(t, 'tag', 64)).filter(Boolean))],
    notes: text(h.notes ?? '', 'notes', 20_000),
    createdAt: time(h.createdAt ?? 0),
    updatedAt: time(h.updatedAt ?? 0),
    rdpFullscreen: bool(h.rdpFullscreen ?? true, 'full screen setting'),
    startupCommand: text(h.startupCommand ?? '', 'startup command'),
    bookmarks: list(h.bookmarks ?? [], 'favorites', 500, (p) => path(p, 'favorite')),
    folderColors: record(h.folderColors ?? {}, 'folder colors', 2000, (k) => path(k, 'folder'), (c): FolderColor =>
      oneOf(c, 'folder color', FOLDER_COLORS)
    )
  }
  if (h.lastUsedAt !== undefined) host.lastUsedAt = time(h.lastUsedAt)
  return host
}

export function cleanIdentity(v: unknown): Identity {
  const i = obj(v, 'identity')
  return {
    id: id(i.id ?? '', 'identity id'),
    label: line(i.label ?? '', 'label', 256),
    username: line(i.username ?? '', 'username', 256),
    password: text(i.password ?? '', 'password'),
    keyId: id(i.keyId ?? '', 'key'),
    createdAt: time(i.createdAt ?? 0),
    updatedAt: time(i.updatedAt ?? 0)
  }
}

export function cleanSnippet(v: unknown): Snippet {
  const s = obj(v, 'snippet')
  return {
    id: id(s.id ?? '', 'snippet id'),
    label: line(s.label ?? '', 'label', 256),
    command: text(s.command ?? '', 'command', 64 * 1024),
    createdAt: time(s.createdAt ?? 0),
    updatedAt: time(s.updatedAt ?? 0)
  }
}

export function cleanKnownHost(v: unknown): KnownHost {
  const k = obj(v, 'known host')
  const keyType = line(k.keyType, 'key type', 64)
  const fingerprint = line(k.fingerprint, 'fingerprint', 128)
  if (!/^[a-z0-9@.-]+$/.test(keyType) || !fingerprint.startsWith('SHA256:')) fail('known host')
  return { host: line(k.host, 'known host', 300), keyType, fingerprint, addedAt: time(k.addedAt ?? 0) }
}

export function cleanKey(v: unknown): SshKey {
  const k = obj(v, 'key')
  return {
    id: id(k.id, 'key id'),
    label: line(k.label ?? '', 'label', 256),
    type: line(k.type ?? '', 'key type', 64),
    privateKey: text(k.privateKey, 'private key', 64 * 1024),
    passphrase: text(k.passphrase ?? '', 'passphrase'),
    publicKey: text(k.publicKey ?? '', 'public key', 16 * 1024),
    fingerprint: line(k.fingerprint ?? '', 'fingerprint', 128),
    encrypted: bool(k.encrypted ?? false, 'key flag'),
    createdAt: time(k.createdAt ?? 0),
    updatedAt: time(k.updatedAt ?? 0)
  }
}

const MAX_TYPED_JUMPS = 5

export function cleanTarget(v: unknown, jumps = MAX_TYPED_JUMPS): ConnectTarget {
  const t = obj(v, 'connection target')
  if ('hostId' in t) return { hostId: id(t.hostId, 'host id') }
  const a = obj(t.adhoc, 'connection target')
  if (a.jump !== undefined && jumps < 1) fail('jump host')
  return {
    adhoc: {
      address: address(a.address),
      port: int(a.port, 'port', 1, 65535),
      username: line(a.username ?? '', 'username', 256),
      ...(a.keyId !== undefined ? { keyId: id(a.keyId, 'key') } : {}),
      ...(a.keyFile !== undefined ? { keyFile: path(a.keyFile, 'key file') } : {}),
      ...(a.agentForward === true ? { agentForward: true } : {}),
      ...(a.jump !== undefined ? { jump: cleanTarget(a.jump, jumps - 1) } : {})
    }
  }
}

const THEMES = ['system', 'dark', 'light', 'terminal'] as const
const THEME_COLORS = [
  'background', 'foreground', 'cursor', 'cursorAccent', 'selectionBackground', 'selectionForeground',
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'
] as const

function hex(v: unknown, what: string): string {
  return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : fail(what)
}

function cleanTheme(v: unknown): CustomTheme {
  const t = obj(v, 'theme')
  const colors = obj(t.colors, 'theme colors')
  const out: Record<string, string> = {}
  for (const key of THEME_COLORS) if (colors[key] !== undefined) out[key] = hex(colors[key], 'theme color')
  return {
    id: line(t.id, 'theme id', 64),
    label: line(t.label, 'theme name', 64),
    dark: bool(t.dark, 'theme brightness'),
    accent: hex(t.accent, 'theme accent'),
    colors: out
  }
}
const CURSORS = ['block', 'bar', 'underline'] as const

// partial on purpose: the renderer sends whole settings objects, unknown keys are dropped
export function cleanSettings(v: unknown): Partial<Settings> {
  const s = obj(v, 'settings')
  const out: Partial<Settings> = {}
  const set = <K extends keyof Settings>(key: K, check: (x: unknown) => Settings[K]): void => {
    if (s[key] !== undefined) out[key] = check(s[key])
  }
  set('theme', (x) => oneOf(x, 'theme', THEMES))
  set('terminalFontSize', (x) => int(x, 'font size', 6, 72))
  set('terminalFontFamily', (x) => line(x, 'font family', 512))
  set('terminalLineHeight', (x) => num(x, 'line height', 0.8, 3))
  set('cursorStyle', (x) => oneOf(x, 'cursor style', CURSORS))
  set('scrollback', (x) => int(x, 'scrollback', 0, 1_000_000))
  set('autoLockMinutes', (x) => int(x, 'auto-lock minutes', 0, 1440))
  set('keepAliveSec', (x) => int(x, 'keepalive interval', 0, 600))
  set('editorCommand', (x) => line(x, 'editor', 1024))
  set('terminalTheme', (x) => line(x, 'terminal theme', 64))
  set('localShell', (x) => line(x, 'local shell', 256))
  set('sessionLogFolder', (x) => line(x, 'log folder', 1024))
  set('customThemes', (x) => list(x, 'imported themes', 50, cleanTheme))
  for (const key of [
    'cursorBlink',
    'copyOnSelect',
    'rightClickPaste',
    'sftpShowHidden',
    'autoReconnect',
    'pasteProtection',
    'osc52',
    'bellNotify',
    'restoreTabs',
    'lockOnSystemLock',
    'autoUpdate',
    'checkHosts',
    'sessionLogs'
  ] as const) {
    set(key, (x) => bool(x, key))
  }
  return out
}

const TAB_KINDS = ['ssh', 'sftp', 'docker', 'local'] as const
const PANE_DIRS: readonly PaneDir[] = ['row', 'column']

function cleanPanes(v: unknown, depth = 0): PaneTree<number> {
  const node = obj(v, 'pane')
  if ('tab' in node) return { tab: int(node.tab, 'pane tab', 0, 99) }
  if (depth >= 16) fail('panes')
  return {
    dir: oneOf(node.dir, 'pane direction', PANE_DIRS),
    ratio: num(node.ratio, 'pane size', 0.05, 0.95),
    a: cleanPanes(node.a, depth + 1),
    b: cleanPanes(node.b, depth + 1)
  }
}

export function cleanLocalState(v: unknown): LocalState {
  const s = obj(v, 'session')
  return {
    tabs: list(s.tabs ?? [], 'tabs', 100, (t): SavedTab => {
      const tab = obj(t, 'tab')
      const kind = oneOf(tab.kind, 'tab kind', TAB_KINDS)
      return {
        kind,
        target: kind === 'local' ? { local: line(obj(tab.target, 'tab target').local, 'local shell', 256) } : cleanTarget(tab.target),
        title: text(tab.title ?? '', 'tab title', 512),
        ...(tab.command !== undefined ? { command: text(tab.command, 'tab command') } : {}),
        ...(tab.label !== undefined ? { label: line(tab.label, 'tab name', 128) } : {}),
        ...(tab.color !== undefined ? { color: oneOf(tab.color, 'tab color', FOLDER_COLORS) } : {}),
        ...(tab.files === true ? { files: true } : {})
      }
    }),
    active: int(s.active ?? -1, 'active tab', -1, 100),
    splits: list(s.splits ?? [], 'splits', 50, (p) => cleanPanes(p)),
    lastPaths: record(s.lastPaths ?? {}, 'folders', 1000, (k) => line(k, 'folder key', 512), (p) => path(p)),
    ...(s.filesWidth !== undefined ? { filesWidth: int(s.filesWidth, 'files panel width', 200, 4000) } : {})
  }
}

export function cleanEnrollment(v: unknown): PasskeyEnrollment {
  const e = obj(v, 'passkey')
  return {
    credentialId: line(e.credentialId, 'passkey id', 1024),
    salt: line(e.salt, 'passkey salt', 128),
    rpId: line(e.rpId, 'passkey site', 253),
    transports: list(e.transports ?? [], 'passkey transports', 10, (t) => line(t, 'transport', 32))
  }
}

const KEY_TYPES: readonly KeyGenType[] = ['ed25519', 'rsa-4096', 'ecdsa-256', 'ecdsa-521']

export function cleanKeyGen(v: unknown): KeyGenRequest {
  const r = obj(v, 'key request')
  return {
    type: oneOf(r.type, 'key type', KEY_TYPES),
    label: line(r.label ?? '', 'label', 256),
    comment: line(r.comment ?? '', 'comment', 256),
    passphrase: text(r.passphrase ?? '', 'passphrase')
  }
}

export function cleanKeyImport(v: unknown): KeyImportRequest {
  const r = obj(v, 'key')
  return {
    label: line(r.label ?? '', 'label', 256),
    privateKey: text(r.privateKey, 'private key', 64 * 1024),
    passphrase: text(r.passphrase ?? '', 'passphrase')
  }
}

export function cleanPromptResponse(v: unknown): PromptResponse | null {
  if (v === null) return null
  const r = obj(v, 'answer')
  return {
    values: record(r.values ?? {}, 'answer', 32, (k) => line(k, 'answer', 64), (x) => text(x, 'answer')),
    checked: bool(r.checked ?? false, 'answer'),
    ...(r.choice !== undefined ? { choice: line(r.choice, 'answer', 64) } : {})
  }
}

export const dockerAction = (v: unknown): DockerAction => oneOf(v, 'container action', ['start', 'stop', 'restart'])
export const dockerCommand = (v: unknown): DockerCommand => oneOf(v, 'container command', ['shell', 'logs'])
export const paths = (v: unknown): string[] => list(v, 'paths', 10_000, (p) => path(p))

const INT64 = 2n ** 63n
const DB_TEXT_MAX = 64 * 1024 * 1024

export function dbValue(v: unknown): DbValue {
  if (v === null) return null
  if (typeof v === 'string') return text(v, 'value', DB_TEXT_MAX)
  if (typeof v === 'number') return num(v, 'value', -Number.MAX_VALUE, Number.MAX_VALUE)
  if (typeof v === 'bigint' && v >= -INT64 && v < INT64) return v
  return fail('value')
}

export const dbName = (v: unknown, what: string): string => text(v, what, 1024)
export const dbKey = (v: unknown): DbKey => list(v, 'row', 64, (x) => (x instanceof Uint8Array ? x : dbValue(x)))
export const dbKeys = (v: unknown): DbKey[] => list(v, 'rows', 100_000, dbKey)

export const dbChanges = (v: unknown): DbChange[] =>
  list(v, 'changes', 2000, (x) => {
    const c = obj(x, 'change')
    return { column: dbName(c.column, 'column'), value: dbValue(c.value) }
  })

export function dbPageRequest(v: unknown): DbPageRequest {
  const r = obj(v, 'page')
  const sort = r.sort === null ? null : obj(r.sort, 'sort')
  return {
    table: dbName(r.table, 'table'),
    offset: int(r.offset, 'offset', 0, 2 ** 53 - 1),
    limit: int(r.limit, 'limit', 1, 1000),
    sort: sort && { column: dbName(sort.column, 'sort'), desc: bool(sort.desc, 'sort') },
    filter: text(r.filter, 'filter', 1024)
  }
}
