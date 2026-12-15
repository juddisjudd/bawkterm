import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { BawkApi } from '@shared/api'
import type { IpcResult } from '@shared/types'

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const result = (await ipcRenderer.invoke(channel, ...args)) as IpcResult<T>
  if (!result.ok) throw new Error(result.error)
  return result.value
}

function on<A extends unknown[]>(channel: string, cb: (...args: A) => void): () => void {
  const listener = (_: Electron.IpcRendererEvent, ...args: unknown[]): void => cb(...(args as A))
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: BawkApi = {
  platform: process.platform,
  vault: {
    status: () => invoke('vault:status'),
    get: () => invoke('vault:get'),
    create: (password, remember) => invoke('vault:create', password, remember),
    unlock: (password, remember) => invoke('vault:unlock', password, remember),
    lock: () => invoke('vault:lock'),
    setRemember: (on, password) => invoke('vault:setRemember', on, password),
    verifyPassword: (password) => invoke('vault:verifyPassword', password),
    changePassword: (current, next) => invoke('vault:changePassword', current, next),
    onChanged: (cb) => on('vault:changed', cb)
  },
  unlock: {
    status: () => invoke('unlock:status'),
    hello: () => invoke('unlock:hello'),
    enableHello: (password) => invoke('unlock:enableHello', password),
    disableHello: () => invoke('unlock:disableHello'),
    passkey: (prfOutput) => invoke('unlock:passkey', prfOutput),
    enablePasskey: (enrollment, prfOutput, password) => invoke('unlock:enablePasskey', enrollment, prfOutput, password),
    disablePasskey: () => invoke('unlock:disablePasskey')
  },
  secrets: {
    reveal: (kind, id, password) => invoke('secrets:reveal', kind, id, password)
  },
  hosts: {
    save: (host) => invoke('hosts:save', host),
    duplicate: (id) => invoke('hosts:duplicate', id),
    remove: (id) => invoke('hosts:remove', id),
    probe: () => invoke('hosts:probe')
  },
  keys: {
    import: (req) => invoke('keys:import', req),
    generate: (req) => invoke('keys:generate', req),
    rename: (id, label) => invoke('keys:rename', id, label),
    remove: (id) => invoke('keys:remove', id),
    readFile: () => invoke('keys:readFile')
  },
  identities: {
    save: (identity) => invoke('identities:save', identity),
    remove: (id) => invoke('identities:remove', id)
  },
  snippets: {
    save: (snippet) => invoke('snippets:save', snippet),
    remove: (id) => invoke('snippets:remove', id)
  },
  sync: {
    status: () => invoke('sync:status'),
    check: (url, token) => invoke('sync:check', url, token),
    create: (url, token, erase) => invoke('sync:create', url, token, erase),
    join: (link) => invoke('sync:join', link),
    chooseFolder: () => invoke('sync:chooseFolder'),
    createFolder: (erase) => invoke('sync:createFolder', erase),
    joinFolder: (link) => invoke('sync:joinFolder', link),
    copyLink: (password) => invoke('sync:copyLink', password),
    now: () => invoke('sync:now'),
    disconnect: () => invoke('sync:disconnect'),
    onStatus: (cb) => on('sync:status', cb)
  },
  session: {
    save: (state) => invoke('session:save', state)
  },
  knownHosts: {
    remove: (host, keyType) => invoke('knownHosts:remove', host, keyType)
  },
  settings: {
    save: (settings) => invoke('settings:save', settings)
  },
  transfer: {
    sources: () => invoke('import:sources'),
    importSource: (id) => invoke('import:source', id),
    importFile: () => invoke('import:file'),
    exportHosts: (format) => invoke('export:hosts', format),
    exportBackup: (pw) => invoke('export:backup', pw)
  },
  ssh: {
    open: (sessionId, target, cols, rows, command) => invoke('ssh:open', sessionId, target, cols, rows, command),
    write: (sessionId, data) => ipcRenderer.send('ssh:write', sessionId, data),
    resize: (sessionId, cols, rows) => ipcRenderer.send('ssh:resize', sessionId, cols, rows),
    ack: (sessionId, bytes) => ipcRenderer.send('ssh:ack', sessionId, bytes),
    close: (sessionId) => invoke('ssh:close', sessionId),
    onData: (cb) => on('ssh:data', cb),
    onStatus: (cb) => on('ssh:status', cb)
  },
  shell: {
    list: () => invoke('pty:list'),
    open: (sessionId, shell, cols, rows) => invoke('pty:open', sessionId, shell, cols, rows),
    write: (sessionId, data) => ipcRenderer.send('pty:write', sessionId, data),
    resize: (sessionId, cols, rows) => ipcRenderer.send('pty:resize', sessionId, cols, rows),
    ack: (sessionId, bytes) => ipcRenderer.send('pty:ack', sessionId, bytes),
    close: (sessionId) => invoke('pty:close', sessionId),
    onData: (cb) => on('pty:data', cb),
    onStatus: (cb) => on('pty:status', cb)
  },
  sftp: {
    open: (sessionId, target) => invoke('sftp:open', sessionId, target),
    attach: (sessionId, terminalId) => invoke('sftp:attach', sessionId, terminalId),
    list: (sessionId, path) => invoke('sftp:list', sessionId, path),
    realpath: (sessionId, path) => invoke('sftp:realpath', sessionId, path),
    mkdir: (sessionId, path) => invoke('sftp:mkdir', sessionId, path),
    rename: (sessionId, from, to) => invoke('sftp:rename', sessionId, from, to),
    chmod: (sessionId, path, mode) => invoke('sftp:chmod', sessionId, path, mode),
    remove: (sessionId, paths) => invoke('sftp:remove', sessionId, paths),
    upload: (sessionId, localPaths, remoteDir) => invoke('sftp:upload', sessionId, localPaths, remoteDir),
    download: (sessionId, remotePaths, localDir) => invoke('sftp:download', sessionId, remotePaths, localDir),
    cancel: (transferId) => invoke('sftp:cancel', transferId),
    close: (sessionId) => invoke('sftp:close', sessionId),
    onStatus: (cb) => on('sftp:status', cb),
    onTransfer: (cb) => on('sftp:transfer', cb),
    readText: (id, path) => invoke('sftp:readText', id, path),
    writeText: (id, path, text, bom, expected) => invoke('sftp:writeText', id, path, text, bom, expected),
    edit: (sessionId, remotePath) => invoke('sftp:edit', sessionId, remotePath),
    editStop: (sessionId, remotePath) => invoke('sftp:editStop', sessionId, remotePath),
    onEdit: (cb) => on('sftp:edit', cb)
  },
  db: {
    load: (dbId, sessionId, path) => invoke('db:load', dbId, sessionId, path),
    tables: (dbId) => invoke('db:tables', dbId),
    page: (dbId, req) => invoke('db:page', dbId, req),
    row: (dbId, table, key) => invoke('db:row', dbId, table, key),
    update: (dbId, table, key, changes) => invoke('db:update', dbId, table, key, changes),
    insert: (dbId, table, changes) => invoke('db:insert', dbId, table, changes),
    remove: (dbId, table, keys) => invoke('db:remove', dbId, table, keys),
    query: (dbId, sql) => invoke('db:query', dbId, sql),
    save: (dbId, sessionId, force) => invoke('db:save', dbId, sessionId, force),
    close: (dbId) => invoke('db:close', dbId)
  },
  rdp: {
    launch: (target) => invoke('rdp:launch', target)
  },
  docker: {
    open: (sessionId, target) => invoke('docker:open', sessionId, target),
    list: (sessionId) => invoke('docker:list', sessionId),
    stats: (sessionId) => invoke('docker:stats', sessionId),
    action: (sessionId, containerId, action) => invoke('docker:action', sessionId, containerId, action),
    command: (sessionId, containerId, kind) => invoke('docker:command', sessionId, containerId, kind),
    close: (sessionId) => invoke('docker:close', sessionId),
    onStatus: (cb) => on('docker:status', cb)
  },
  local: {
    home: () => invoke('local:home'),
    downloads: () => invoke('local:downloads'),
    logFolder: () => invoke('logs:folder'),
    chooseLogFolder: () => invoke('logs:choose'),
    openLogFolder: () => invoke('logs:open'),
    pickFiles: () => invoke('local:pickFiles'),
    list: (path) => invoke('local:list', path),
    mkdir: (path) => invoke('local:mkdir', path),
    rename: (from, to) => invoke('local:rename', from, to),
    trash: (paths) => invoke('local:trash', paths),
    open: (path) => invoke('shell:open', path)
  },
  prompts: {
    onRequest: (cb) => on('prompt:request', cb),
    onCancel: (cb) => on('prompt:cancel', cb),
    respond: (id, res) => ipcRenderer.send('prompt:respond', id, res)
  },
  win: {
    focus: () => ipcRenderer.send('window:focus'),
    minimize: () => ipcRenderer.send('window:minimize'),
    toggleMaximize: () => ipcRenderer.send('window:toggleMaximize'),
    close: () => ipcRenderer.send('window:close'),
    isMaximized: () => invoke('window:isMaximized'),
    onMaximized: (cb) => on('window:maximized', cb)
  },
  update: {
    status: () => invoke('update:status'),
    check: () => invoke('update:check'),
    install: () => invoke('update:install'),
    onStatus: (cb) => on('update:status', cb)
  },
  app: {
    openExternal: (url) => ipcRenderer.send('app:openExternal', url),
    copy: (text) => ipcRenderer.send('app:copy', text),
    pathForFile: (file) => webUtils.getPathForFile(file),
    editors: () => invoke('app:editors'),
    terminalLooks: () => invoke('app:terminalLooks'),
    pickEditor: () => invoke('app:pickEditor')
  }
}

contextBridge.exposeInMainWorld('api', api)
