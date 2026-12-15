export type HostKind = 'ssh' | 'rdp'

export interface TextFile {
  text: string
  bom: boolean
  mtime: number
  size: number
}

export type SaveResult = { conflict: true } | { conflict: false; mtime: number; size: number; dirty?: boolean }

// integers arrive as bigint so large ids keep every digit; blobs and long text only as a preview
export type DbCell = null | bigint | number | string | { blob: number } | { text: string; length: number }

export type DbValue = null | bigint | number | string

// identifies one row: [rowid], or the primary key values of a WITHOUT ROWID table
export type DbKey = (DbValue | Uint8Array)[]

export interface DbChange {
  column: string
  value: DbValue
}

export interface DbTable {
  name: string
  kind: 'table' | 'view'
  rows: number | null
  editable: boolean
}

export interface DbColumn {
  name: string
  type: string
  pk: boolean
  notNull: boolean
  default: string | null
  generated: boolean
}

export interface DbPageRequest {
  table: string
  offset: number
  limit: number
  sort: { column: string; desc: boolean } | null
  filter: string
}

export interface DbPage {
  columns: DbColumn[]
  rows: { key: DbKey | null; cells: DbCell[] }[]
  total: number
  editable: boolean
}

export interface DbInfo {
  tables: DbTable[]
  size: number
  readOnly: string | null
}

export interface DbResult {
  columns: string[]
  rows: DbCell[][]
  more: boolean
  statements: number
  changes: number
  dirty: boolean
  error: string | null
}

export interface EditorChoice {
  name: string
  command: string
}

export type FolderColor = 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple'

export interface Host {
  id: string
  kind: HostKind
  label: string
  address: string
  port: number
  group: string
  username: string
  password: string
  keyId: string
  identityId: string
  useAgent: boolean
  agentForward: boolean
  legacyAlgorithms: boolean
  jumpHostId: string
  tags: string[]
  notes: string
  createdAt: number
  updatedAt: number
  rdpFullscreen: boolean
  startupCommand: string
  bookmarks: string[]
  folderColors: Record<string, FolderColor>
  lastUsedAt?: number
}

export interface HostReach {
  // port-only: the port takes connections but no SSH server greets on it
  state: 'up' | 'port-only' | 'down'
  ms?: number
  live?: boolean
  reason?: string
}

export interface SshKey {
  id: string
  label: string
  type: string
  privateKey: string
  passphrase: string
  publicKey: string
  fingerprint: string
  encrypted: boolean
  createdAt: number
  updatedAt: number
}

export interface Identity {
  id: string
  label: string
  username: string
  password: string
  keyId: string
  createdAt: number
  updatedAt: number
}

export interface KnownHost {
  host: string
  keyType: string
  fingerprint: string
  addedAt: number
}

export interface Snippet {
  id: string
  label: string
  command: string
  createdAt: number
  updatedAt: number
}

export interface ServerSyncConfig {
  url: string
  token: string
  key: string
}

// a folder that Dropbox, OneDrive, iCloud Drive, Syncthing or a network share keeps the same on every device
export interface FolderSyncConfig {
  kind: 'folder'
  folder: string
  key: string
  // names this device's own file in the folder, so no two devices ever write the same file
  device: string
}

export type SyncConfig = ServerSyncConfig | FolderSyncConfig

export interface SyncState {
  config: SyncConfig | null
  lastSeq: number
  // per file in a sync folder: the size and time last read, so unchanged files are skipped
  folderSeen?: Record<string, string>
  // the stamp this device last wrote into its own file, to notice another computer writing as this device
  folderWrote?: string
  synced: Record<string, number>
  // deletion times, so a replayed old copy of a deleted item is not brought back
  tombstones: Record<string, number>
  // this device has written the reset marker for its key
  marked?: boolean
  lastSyncAt?: number
  lastError?: string
}

export type UpdateState = 'idle' | 'checking' | 'downloading' | 'ready' | 'none' | 'error'

export interface UpdateStatus {
  // false in dev builds, where a package manager owns updates (Flatpak, AUR, tar.gz) and on unsigned macOS builds
  supported: boolean
  managedBy?: 'dev' | 'flatpak' | 'package' | 'manual'
  state: UpdateState
  version?: string
  percent?: number
  error?: string
}

export type SyncPhase = 'off' | 'idle' | 'syncing' | 'error'

export interface SyncStatus {
  phase: SyncPhase
  lastSyncAt?: number
  error?: string
}

export type ThemeSetting = 'system' | 'dark' | 'light' | 'terminal'
export type CursorStyle = 'block' | 'bar' | 'underline'

export interface CustomTheme {
  id: string
  label: string
  dark: boolean
  accent: string
  colors: Record<string, string>
}

export interface TerminalPalette {
  background: string
  foreground: string
  cursor?: string
  selection?: string
  selectionText?: string
  // black, red, green, yellow, blue, magenta, cyan, white, then the bright set
  ansi: string[]
}

export interface TerminalLook {
  terminal: string
  name: string
  palette?: TerminalPalette
  // a scheme the terminal names but defines elsewhere, matched against the built-in themes
  scheme?: string
  fonts?: string[]
  fontSize?: number
  cursorStyle?: CursorStyle
  cursorBlink?: boolean
}

export interface Settings {
  theme: ThemeSetting
  terminalFontSize: number
  terminalFontFamily: string
  terminalLineHeight: number
  cursorStyle: CursorStyle
  cursorBlink: boolean
  scrollback: number
  copyOnSelect: boolean
  rightClickPaste: boolean
  autoLockMinutes: number
  sftpShowHidden: boolean
  keepAliveSec: number
  editorCommand: string
  autoReconnect: boolean
  pasteProtection: boolean
  osc52: boolean
  bellNotify: boolean
  terminalTheme: string
  // empty: the first shell bawkterm finds
  localShell: string
  restoreTabs: boolean
  lockOnSystemLock: boolean
  autoUpdate: boolean
  customThemes: CustomTheme[]
  checkHosts: boolean
  sessionLogs: boolean
  // empty: a "bawkterm logs" folder in Documents
  sessionLogFolder: string
}

export interface VaultData {
  version: 1
  hosts: Host[]
  keys: SshKey[]
  identities: Identity[]
  knownHosts: KnownHost[]
  snippets: Snippet[]
  settings: Settings
  sync: SyncState
  local: LocalState
}

export interface SavedTab {
  kind: 'ssh' | 'sftp' | 'docker' | 'local'
  target: TabTarget
  title: string
  command?: string
  label?: string
  color?: FolderColor
  files?: boolean
}

// row puts the panes side by side, column stacks them
export type PaneDir = 'row' | 'column'

export type PaneTree<T> = { tab: T } | { dir: PaneDir; ratio: number; a: PaneTree<T>; b: PaneTree<T> }

// per device, never synced
export interface LocalState {
  tabs: SavedTab[]
  active: number
  splits: PaneTree<number>[]
  lastPaths: Record<string, string>
  filesWidth?: number
}

export interface PasskeyEnrollment {
  credentialId: string
  salt: string
  rpId: string
  transports: string[]
}

export interface UnlockStatus {
  hello: { supported: boolean; enabled: boolean }
  passkey: ({ enabled: true } & PasskeyEnrollment) | { enabled: false }
}

export type VaultState = 'none' | 'locked' | 'unlocked'

export interface VaultStatus {
  state: VaultState
  remembered: boolean
  canRemember: boolean
}

export type KeyGenType = 'ed25519' | 'rsa-4096' | 'ecdsa-256' | 'ecdsa-521'

export interface KeyGenRequest {
  type: KeyGenType
  label: string
  comment: string
  passphrase: string
}

export interface KeyImportRequest {
  label: string
  privateKey: string
  passphrase: string
}

export interface AdhocTarget {
  address: string
  port: number
  username: string
  keyId?: string
  // a private key file on this computer, used without adding it to the keychain
  keyFile?: string
  agentForward?: boolean
  jump?: ConnectTarget
}

export type ConnectTarget = { hostId: string } | { adhoc: AdhocTarget }

// a tab runs either on a server or in a shell on this computer, named by its id from the detected list
export type TabTarget = ConnectTarget | { local: string }

export interface LocalShell {
  id: string
  name: string
}

export type SessionStatus = 'connecting' | 'connected' | 'closed' | 'error'

export interface ContainerInfo {
  id: string
  name: string
  image: string
  state: string
  status: string
  ports: string
  project: string
  service: string
}

export interface ContainerStats {
  id: string
  cpu: string
  mem: string
}

export type DockerAction = 'start' | 'stop' | 'restart'
export type DockerCommand = 'shell' | 'logs'

export type EditState = 'open' | 'uploading' | 'uploaded' | 'error' | 'closed'

export interface EditInfo {
  sessionId: string
  remotePath: string
  name: string
  state: EditState
  message?: string
  at: number
}

export interface SessionEvent {
  sessionId: string
  status: SessionStatus
  message?: string
  dropped?: boolean
}

export interface FileEntry {
  name: string
  path: string
  kind: 'file' | 'dir' | 'link'
  linkDir: boolean
  size: number
  mtime: number
  mode: number
}

export type TransferDirection = 'upload' | 'download' | 'delete'
export type TransferState = 'queued' | 'active' | 'done' | 'error' | 'cancelled' | 'skipped'

export interface TransferInfo {
  id: string
  sessionId: string
  direction: TransferDirection
  name: string
  source: string
  dest: string
  bytes: number
  total: number
  files: number
  filesDone: number
  scanning?: boolean
  state: TransferState
  error?: string
  startedAt: number
}

export interface PromptField {
  name: string
  label: string
  secret?: boolean
  value?: string
}

export type PromptKind = 'hostkey-new' | 'hostkey-changed' | 'credentials' | 'kbd-interactive' | 'passphrase' | 'confirm'

export interface PromptRequest {
  id: string
  sessionId: string
  kind: PromptKind
  title: string
  message: string
  detail?: string
  fields: PromptField[]
  confirmLabel: string
  danger?: boolean
  checkbox?: { name: string; label: string }
  choices?: PromptChoice[]
}

export interface PromptChoice {
  id: string
  label: string
  danger?: boolean
}

export interface PromptResponse {
  values: Record<string, string>
  checked: boolean
  choice?: string
}

export interface ImportSummary {
  hosts: number
  keys: number
  identities?: number
  snippets?: number
  skipped: string[]
}

export type ImportSourceId = 'ssh-config' | 'putty' | 'kitty' | 'winscp' | 'filezilla' | 'mobaxterm'

export interface ImportSource {
  id: ImportSourceId
  label: string
  count: number
}

export type HostExportFormat = 'ssh-config' | 'csv'

export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: string }
