import { app, safeStorage } from 'electron'
import { existsSync, promises as fs } from 'node:fs'
import { join } from 'node:path'
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scrypt } from 'node:crypto'
import { DEFAULT_SETTINGS, blankHost, emptyLocal, emptySync, emptyVault } from '@shared/defaults'
import type { Settings, VaultData, VaultStatus } from '@shared/types'
import { writeFileAtomic } from './files'

export interface KdfParams {
  name: 'scrypt'
  N: number
  r: number
  p: number
  salt: string
}

export interface Wrapped {
  iv: string
  tag: string
  data: string
}

interface Sealed {
  cipher: 'aes-256-gcm'
  iv: string
  tag: string
  data: string
}

// v1: data encrypted directly with the password-derived key
interface VaultFileV1 extends Sealed {
  format: 'bawkterm-vault'
  version: 1
  kdf: KdfParams
}

// v2: data encrypted with a random vault key; each unlock method stores its own wrapped copy
interface VaultFileV2 extends Sealed {
  format: 'bawkterm-vault'
  version: 2
  password: { kdf: KdfParams; key: Wrapped }
}

type VaultFile = VaultFileV1 | VaultFileV2

const KDF_DEFAULTS = { N: 2 ** 17, r: 8, p: 1 }
const MIN_PASSWORD = 8
const DATA_AAD = Buffer.from('bawkterm-vault/1')

export function deriveKey(password: string, kdf: KdfParams): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password.normalize('NFKC'),
      Buffer.from(kdf.salt, 'base64'),
      32,
      { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 256 * kdf.N * kdf.r },
      (err, key) => (err ? reject(err) : resolve(key))
    )
  })
}

// on Linux without a keyring Electron falls back to a fixed built-in key, which protects nothing
async function osEncryptionAvailable(): Promise<boolean> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) return false
  if (process.platform !== 'linux') return true
  return !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())
}

export function newKdf(): KdfParams {
  return { name: 'scrypt', ...KDF_DEFAULTS, salt: randomBytes(16).toString('base64') }
}

export function encrypt(key: Buffer, plaintext: Buffer, aad: Buffer): Wrapped {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 })
  cipher.setAAD(aad)
  const data = Buffer.concat([cipher.update(plaintext), cipher.final()])
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }
}

export function decrypt(key: Buffer, box: Wrapped, aad: Buffer): Buffer {
  const iv = Buffer.from(box.iv, 'base64')
  const tag = Buffer.from(box.tag, 'base64')
  if (iv.length !== 12 || tag.length !== 16) throw new Error('Damaged encrypted data')
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 })
  decipher.setAAD(aad)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(Buffer.from(box.data, 'base64')), decipher.final()])
}

function parseData(plaintext: Buffer): VaultData {
  try {
    return normalize(JSON.parse(plaintext.toString('utf8')))
  } finally {
    plaintext.fill(0)
  }
}

export function wrapKey(kek: Buffer, key: Buffer, purpose: string): Wrapped {
  return encrypt(kek, key, Buffer.from(`bawkterm-key/${purpose}`))
}

export function unwrapKey(kek: Buffer, wrapped: Wrapped, purpose: string): Buffer {
  return decrypt(kek, wrapped, Buffer.from(`bawkterm-key/${purpose}`))
}

const RENAMED_TERMINAL_THEMES: Record<string, string> = {
  'bawk-dark': 'auto',
  'bawk-light': 'auto',
  'one-half-dark': 'one-dark'
}

function renameThemes(settings: Settings): Settings {
  const renamed = RENAMED_TERMINAL_THEMES[settings.terminalTheme]
  return renamed ? { ...settings, terminalTheme: renamed } : settings
}

function normalize(raw: Partial<VaultData>): VaultData {
  const base = emptyVault()
  return {
    version: 1,
    hosts: (raw.hosts ?? []).map((h) => ({ ...blankHost(), ...h })),
    keys: (raw.keys ?? base.keys).map((k) => ({ ...k, updatedAt: k.updatedAt ?? k.createdAt })),
    identities: (raw.identities ?? base.identities).map((i) => ({ ...i, updatedAt: i.updatedAt ?? i.createdAt })),
    knownHosts: raw.knownHosts ?? base.knownHosts,
    snippets: raw.snippets ?? base.snippets,
    settings: renameThemes({ ...DEFAULT_SETTINGS, ...(raw.settings ?? {}) }),
    sync: { ...emptySync(), ...(raw.sync ?? {}) },
    local: { ...emptyLocal(), ...(raw.local ?? {}) }
  }
}

export class Vault {
  private data: VaultData | null = null
  private key: Buffer | null = null
  private passwordLock: VaultFileV2['password'] | null = null
  private writing: Promise<void> = Promise.resolve()
  private listeners = new Set<(data: VaultData | null) => void>()

  private readonly file = join(app.getPath('userData'), 'vault.json')
  private readonly rememberFile = join(app.getPath('userData'), 'vault.key')

  onChange(fn: (data: VaultData | null) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit(): void {
    for (const fn of this.listeners) fn(this.data)
  }

  get unlocked(): boolean {
    return this.data !== null
  }

  get exists(): boolean {
    return existsSync(this.file)
  }

  async status(): Promise<VaultStatus> {
    return {
      state: this.data ? 'unlocked' : this.exists ? 'locked' : 'none',
      remembered: existsSync(this.rememberFile),
      canRemember: await osEncryptionAvailable()
    }
  }

  get(): VaultData {
    if (!this.data) throw new Error('Vault is locked')
    return this.data
  }

  // re-checks the master password before actions that grant lasting access (new unlock methods, sync link)
  async verifyPassword(password: string): Promise<void> {
    if (!this.key || !this.passwordLock) throw new Error('Vault is locked')
    const derived = await deriveKey(typeof password === 'string' ? password : '', this.passwordLock.kdf)
    try {
      const check = unwrapKey(derived, this.passwordLock.key, 'password')
      const same = check.equals(this.key)
      check.fill(0)
      if (!same) throw new Error()
    } catch {
      throw new Error('Wrong master password')
    } finally {
      derived.fill(0)
    }
  }

  wrapCurrentKey(kek: Buffer, purpose: string): Wrapped {
    if (!this.key) throw new Error('Vault is locked')
    return wrapKey(kek, this.key, purpose)
  }

  async tryAutoUnlock(): Promise<boolean> {
    if (this.data || !existsSync(this.rememberFile) || !this.exists) return false
    if (!(await osEncryptionAvailable())) return false
    let reEncrypt = false
    try {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(await fs.readFile(this.rememberFile))
      const key = Buffer.from(result, 'base64')
      const file = await this.readFile()
      if (file.version === 1) await this.openLegacy(file, key)
      else this.openWithKey(file, key)
      reEncrypt = shouldReEncrypt
    } catch {
      await fs.rm(this.rememberFile, { force: true })
      return false
    }
    // a file from the deprecated sync encryptor still opens, but Electron asks for it to be rewritten
    if (reEncrypt) await this.setRemember(true).catch(() => {})
    return true
  }

  async create(password: string, remember: boolean): Promise<VaultData> {
    if (this.exists) throw new Error('A vault already exists')
    if (password.length < MIN_PASSWORD) throw new Error(`Use at least ${MIN_PASSWORD} characters`)
    const kdf = newKdf()
    const key = randomBytes(32)
    const derived = await deriveKey(password, kdf)
    const passwordLock = { kdf, key: wrapKey(derived, key, 'password') }
    derived.fill(0)
    const rememberBlob = remember ? await this.sealRemember(key) : null
    const data = emptyVault()
    try {
      await this.persistState(key, passwordLock, data)
      if (rememberBlob) await writeFileAtomic(this.rememberFile, rememberBlob)
    } catch (err) {
      key.fill(0)
      throw err
    }
    this.key = key
    this.passwordLock = passwordLock
    this.data = data
    this.emit()
    return this.data
  }

  async unlock(password: string, remember: boolean): Promise<VaultData> {
    const file = await this.readFile()
    if (file.version === 1) {
      await this.openLegacy(file, await deriveKey(password, file.kdf))
      if (remember) {
        try {
          await this.setRemember(true)
        } catch (err) {
          this.lock()
          throw err
        }
      } else {
        await this.setRemember(false)
      }
      this.emit()
      return this.data!
    }
    let key: Buffer
    const derived = await deriveKey(password, file.password.kdf)
    try {
      key = unwrapKey(derived, file.password.key, 'password')
    } catch {
      throw new Error('Wrong master password')
    } finally {
      derived.fill(0)
    }
    let plaintext: Buffer
    try {
      plaintext = decrypt(key, file, DATA_AAD)
    } catch {
      key.fill(0)
      throw new Error('This unlock method no longer matches the vault')
    }
    try {
      if (remember) {
        const blob = await this.sealRemember(key)
        await writeFileAtomic(this.rememberFile, blob)
      } else {
        await this.setRemember(false)
      }
    } catch (err) {
      plaintext.fill(0)
      key.fill(0)
      throw err
    }
    this.data = parseData(plaintext)
    this.key?.fill(0)
    this.key = key
    this.passwordLock = file.password
    this.emit()
    return this.data
  }

  // for unlock methods that hold their own wrapped copy of the vault key
  async unlockWithKey(key: Buffer): Promise<VaultData> {
    const file = await this.readFile()
    if (file.version === 1) throw new Error('Unlock with your master password once to finish upgrading the vault')
    this.openWithKey(file, key)
    this.emit()
    return this.data!
  }

  private openWithKey(file: VaultFileV2, key: Buffer): void {
    let plaintext: Buffer
    try {
      plaintext = decrypt(key, file, DATA_AAD)
    } catch {
      throw new Error('This unlock method no longer matches the vault')
    }
    this.data = parseData(plaintext)
    this.key?.fill(0)
    this.key = key
    this.passwordLock = file.password
  }

  // upgrades a v1 vault: new random vault key, wrapped by the password-derived key
  private async openLegacy(file: VaultFileV1, passwordKey: Buffer): Promise<void> {
    let plaintext: Buffer
    try {
      plaintext = decrypt(passwordKey, file, DATA_AAD)
    } catch {
      throw new Error('Wrong master password')
    }
    this.data = parseData(plaintext)
    this.key = randomBytes(32)
    this.passwordLock = { kdf: file.kdf, key: wrapKey(passwordKey, this.key, 'password') }
    passwordKey.fill(0)
    const remembered = existsSync(this.rememberFile)
    await this.persist()
    if (remembered) await this.setRemember(true)
  }

  lock(): void {
    this.key?.fill(0)
    this.key = null
    this.data = null
    this.emit()
  }

  private async sealRemember(key: Buffer): Promise<Buffer> {
    if (!(await osEncryptionAvailable())) throw new Error('No system keyring is available to hold the vault key')
    return safeStorage.encryptStringAsync(key.toString('base64'))
  }

  async setRemember(on: boolean): Promise<void> {
    if (!on) {
      await fs.rm(this.rememberFile, { force: true })
      return
    }
    if (!this.key) throw new Error('Vault is locked')
    await writeFileAtomic(this.rememberFile, await this.sealRemember(this.key))
  }

  // a new password also gets a new vault key, so old copies of the vault file, its backup and every other
  // unlock method stop working; the caller revokes Windows Hello and passkey unlock afterwards
  async changePassword(current: string, next: string): Promise<void> {
    if (!this.data || !this.key || !this.passwordLock) throw new Error('Vault is locked')
    if (next.length < MIN_PASSWORD) throw new Error(`Use at least ${MIN_PASSWORD} characters`)
    try {
      await this.verifyPassword(current)
    } catch {
      throw new Error('Current password is wrong')
    }
    const kdf = newKdf()
    const derived = await deriveKey(next, kdf)
    const nextKey = randomBytes(32)
    const nextLock = { kdf, key: wrapKey(derived, nextKey, 'password') }
    derived.fill(0)
    if (!this.data || !this.key || !this.passwordLock) {
      nextKey.fill(0)
      throw new Error('Vault is locked')
    }
    const previous = this.key
    try {
      await this.persistState(nextKey, nextLock, this.data, true)
    } catch (err) {
      nextKey.fill(0)
      throw err
    }
    if (!this.data || this.key !== previous) {
      nextKey.fill(0)
      throw new Error('Vault is locked')
    }
    this.key = nextKey
    this.passwordLock = nextLock
    previous.fill(0)
    if (existsSync(this.rememberFile)) await this.setRemember(true).catch(() => {})
  }

  async mutate<T>(fn: (data: VaultData) => T): Promise<T> {
    const result = fn(this.get())
    await this.persist()
    this.emit()
    return result
  }

  newId(): string {
    return randomUUID()
  }

  // a damaged vault.json (for example after a crash on an old build) falls back to the previous copy
  private async readFile(): Promise<VaultFile> {
    const parse = async (path: string): Promise<VaultFile> => {
      const file = JSON.parse(await fs.readFile(path, 'utf8')) as VaultFile
      if (file.format !== 'bawkterm-vault' || (file.version !== 1 && file.version !== 2)) {
        throw new Error('Unknown vault format')
      }
      return file
    }
    try {
      return await parse(this.file)
    } catch (err) {
      if (!(err instanceof SyntaxError) || !existsSync(`${this.file}.bak`)) throw err
      return parse(`${this.file}.bak`)
    }
  }

  private persist(): Promise<void> {
    const key = this.key
    const passwordLock = this.passwordLock
    const data = this.data
    if (!key || !passwordLock || !data) return Promise.reject(new Error('Vault is locked'))
    return this.persistState(key, passwordLock, data)
  }

  private persistState(key: Buffer, passwordLock: VaultFileV2['password'], data: VaultData, refreshBackup = false): Promise<void> {
    const plaintext = Buffer.from(JSON.stringify(data), 'utf8')
    const file: VaultFileV2 = {
      format: 'bawkterm-vault',
      version: 2,
      password: passwordLock,
      cipher: 'aes-256-gcm',
      ...encrypt(key, plaintext, DATA_AAD)
    }
    plaintext.fill(0)
    const sealed = JSON.stringify(file)
    this.writing = this.writing.catch(() => {}).then(async () => {
      await writeFileAtomic(this.file, sealed, !refreshBackup && existsSync(this.file))
      if (refreshBackup) await fs.copyFile(this.file, `${this.file}.bak`)
    })
    return this.writing
  }
}
