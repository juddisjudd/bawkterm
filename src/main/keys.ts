import { createHash } from 'node:crypto'
import { promises as fsp } from 'node:fs'
import { basename } from 'node:path'
import { utils, type ParsedKey } from 'ssh2'
import type { KeyGenRequest, KeyImportRequest, SshKey } from '@shared/types'
import { isPpk, ppkPublic, ppkToOpenSsh } from './ppk'

export function fingerprintOf(publicBlob: Buffer): string {
  return 'SHA256:' + createHash('sha256').update(publicBlob).digest('base64').replace(/=+$/, '')
}

export function isEncryptedKeyError(err: Error): boolean {
  return /encrypted|passphrase|decrypt/i.test(err.message)
}

export async function parsePrivateKey(pem: string, passphrase?: string): Promise<ParsedKey | Error> {
  if (isPpk(pem)) {
    const openssh = await ppkToOpenSsh(pem, passphrase)
    return openssh instanceof Error ? openssh : parsePrivateKey(openssh)
  }
  const parsed = utils.parseKey(pem, passphrase || undefined)
  if (parsed instanceof Error) return parsed
  const key = Array.isArray(parsed) ? parsed[0] : parsed
  if (!key) return new Error('No key found')
  if (!key.isPrivateKey()) return new Error('This is a public key. Import the private key file instead.')
  return key
}

export function parsePublicBlob(blob: Buffer): string {
  const parsed = utils.parseKey(blob)
  if (parsed instanceof Error) return 'unknown'
  return (Array.isArray(parsed) ? parsed[0] : parsed)?.type ?? 'unknown'
}

export type KeyFields = Omit<SshKey, 'id' | 'createdAt' | 'updatedAt'>

const MAX_KEY_FILE = 64 * 1024

const lockedMessage = (passphrase: string): string =>
  passphrase ? 'Wrong passphrase for this key' : 'This key is encrypted. Enter its passphrase.'

// a PuTTY key keeps its public half unencrypted, so a locked one still shows its type and fingerprint
function lockedPpk(label: string, privateKey: string): KeyFields {
  const pub = ppkPublic(privateKey)
  return {
    label: label || pub.comment || 'Encrypted key',
    type: pub.type,
    privateKey,
    passphrase: '',
    publicKey: `${pub.type} ${pub.blob.toString('base64')}${pub.comment ? ` ${pub.comment}` : ''}`,
    fingerprint: fingerprintOf(pub.blob),
    encrypted: true
  }
}

export async function describeKey(req: KeyImportRequest, allowLocked = false): Promise<KeyFields> {
  const privateKey = req.privateKey.replace(/\r\n/g, '\n').trim() + '\n'
  // a PuTTY key that opens is stored as OpenSSH, so connecting never pays for its key derivation again
  if (isPpk(privateKey)) {
    const openssh = await ppkToOpenSsh(privateKey, req.passphrase)
    if (!(openssh instanceof Error)) return describeKey({ ...req, privateKey: openssh, passphrase: '' }, allowLocked)
    if (!isEncryptedKeyError(openssh)) throw new Error(`Unreadable key: ${openssh.message}`)
    if (!allowLocked) throw new Error(lockedMessage(req.passphrase))
    return lockedPpk(req.label, privateKey)
  }
  const bare = await parsePrivateKey(privateKey)
  const encrypted = bare instanceof Error && isEncryptedKeyError(bare)
  if (bare instanceof Error && !encrypted) throw new Error(`Unreadable key: ${bare.message}`)

  const parsed = encrypted ? await parsePrivateKey(privateKey, req.passphrase) : bare
  if (parsed instanceof Error) {
    if (!allowLocked) throw new Error(lockedMessage(req.passphrase))
    return {
      label: req.label || 'Encrypted key',
      type: 'encrypted',
      privateKey,
      passphrase: '',
      publicKey: '',
      fingerprint: '',
      encrypted: true
    }
  }

  const blob = parsed.getPublicSSH()
  const comment = parsed.comment?.trim()
  return {
    label: req.label || comment || parsed.type,
    type: parsed.type,
    privateKey,
    passphrase: encrypted ? req.passphrase : '',
    publicKey: `${parsed.type} ${blob.toString('base64')}${comment ? ` ${comment}` : ''}`,
    fingerprint: fingerprintOf(blob),
    encrypted
  }
}

export async function readKeyFile(file: string): Promise<KeyFields> {
  if ((await fsp.stat(file)).size > MAX_KEY_FILE) throw new Error('the file is too large to be a private key')
  const fields = await describeKey({ label: '', privateKey: await fsp.readFile(file, 'utf8'), passphrase: '' }, true)
  return fields.type === 'encrypted' ? { ...fields, label: basename(file) } : fields
}

export const sameKey = (a: KeyFields, b: KeyFields): boolean =>
  (!!b.fingerprint && a.fingerprint === b.fingerprint) || a.privateKey === b.privateKey

export async function generateKey(req: KeyGenRequest): Promise<KeyImportRequest> {
  const opts = {
    comment: req.comment || undefined,
    passphrase: req.passphrase || undefined,
    cipher: req.passphrase ? 'aes256-ctr' : undefined
  }
  const pair = await new Promise<{ private: string }>((resolve, reject) => {
    const done = (err: Error | null, res: { private: string }): void => (err ? reject(err) : resolve(res))
    switch (req.type) {
      case 'ed25519':
        utils.generateKeyPair('ed25519', opts, done)
        break
      case 'rsa-4096':
        utils.generateKeyPair('rsa', { ...opts, bits: 4096 }, done)
        break
      case 'ecdsa-256':
        utils.generateKeyPair('ecdsa', { ...opts, bits: 256 }, done)
        break
      case 'ecdsa-521':
        utils.generateKeyPair('ecdsa', { ...opts, bits: 521 }, done)
        break
    }
  })
  return { label: req.label, privateKey: pair.private, passphrase: req.passphrase }
}
