import { existsSync } from 'node:fs'
import {
  AgentProtocol,
  BaseAgent,
  createAgent,
  type GetStreamCallback,
  type IdentityCallback,
  type ParsedKey,
  type SignCallback,
  type SigningRequestOptions
} from 'ssh2'
import { convertSignature } from 'ssh2/lib/protocol/utils.js'

const OPENSSH_AGENT_PIPE = '\\\\.\\pipe\\openssh-ssh-agent'
const ANSWER_TIMEOUT = 5_000

export function agentPaths(): string[] {
  const paths = [process.env.SSH_AUTH_SOCK ?? '']
  if (process.platform === 'win32') {
    if (existsSync(OPENSSH_AGENT_PIPE)) paths.push(OPENSSH_AGENT_PIPE)
    paths.push('pageant')
  }
  return [...new Set(paths.filter(Boolean))]
}

function identities(agent: BaseAgent): Promise<ParsedKey[] | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ANSWER_TIMEOUT)
    agent.getIdentities((err, keys) => {
      clearTimeout(timer)
      resolve(err ? null : ((keys ?? []) as ParsedKey[]))
    })
  })
}

export interface SignHooks {
  signing: (key: ParsedKey) => void
  signed: () => void
}

// a YubiKey often sits in gpg-agent or Pageant while the OpenSSH agent also runs, so every agent is asked
export class AllAgents extends BaseAgent<ParsedKey> {
  private agents: BaseAgent[]
  private owners = new Map<string, BaseAgent>()

  constructor(
    paths: string[],
    private hooks: SignHooks
  ) {
    super()
    this.agents = paths.map((p) => createAgent(p))
  }

  getIdentities(cb: IdentityCallback<ParsedKey>): void {
    void Promise.all(this.agents.map(identities)).then((lists) => {
      if (lists.every((list) => list === null)) return cb(new Error('No SSH agent answered'))
      const owners = new Map<string, BaseAgent>()
      const keys: ParsedKey[] = []
      lists.forEach((list, i) => {
        for (const key of list ?? []) {
          const id = key.getPublicSSH().toString('base64')
          if (owners.has(id)) continue
          owners.set(id, this.agents[i])
          keys.push(key)
        }
      })
      this.owners = owners
      cb(null, keys)
    })
  }

  sign(pubKey: ParsedKey, data: Buffer, options: SigningRequestOptions, cb?: SignCallback): void
  sign(pubKey: ParsedKey, data: Buffer, cb: SignCallback): void
  sign(pubKey: ParsedKey, data: Buffer, options: SigningRequestOptions | SignCallback, cb?: SignCallback): void {
    const done = typeof options === 'function' ? options : (cb ?? (() => {}))
    const opts = typeof options === 'function' ? {} : options
    const id = keyId(pubKey)
    const run = (agent: BaseAgent): void => {
      this.hooks.signing(pubKey)
      agent.sign(pubKey, data, opts, (err, signature) => {
        this.hooks.signed()
        done(err, signature)
      })
    }
    const agent = this.owners.get(id)
    if (agent) return run(agent)
    this.getIdentities(() => {
      const refreshed = this.owners.get(id)
      if (!refreshed) return done(new Error('No SSH agent holds this key'))
      run(refreshed)
    })
  }
}

const keyId = (key: ParsedKey): string => key.getPublicSSH().toString('base64')

// what a server reaches through agent forwarding: the key this host logged in with, plus the local agents' keys
export class ForwardedAgent extends BaseAgent<ParsedKey> {
  own: ParsedKey | null = null
  private agents: AllAgents | null

  constructor(paths: string[]) {
    super()
    this.agents = paths.length ? new AllAgents(paths, { signing: () => {}, signed: () => {} }) : null
  }

  getIdentities(cb: IdentityCallback<ParsedKey>): void {
    const own = this.own ? [this.own] : []
    if (!this.agents) return cb(null, own)
    this.agents.getIdentities((err, keys) => {
      const ownId = this.own && keyId(this.own)
      cb(null, [...own, ...(err ? [] : ((keys ?? []) as ParsedKey[]).filter((k) => keyId(k) !== ownId))])
    })
  }

  sign(pubKey: ParsedKey, data: Buffer, options: SigningRequestOptions, cb?: SignCallback): void
  sign(pubKey: ParsedKey, data: Buffer, cb: SignCallback): void
  sign(pubKey: ParsedKey, data: Buffer, options: SigningRequestOptions | SignCallback, cb?: SignCallback): void {
    const done = typeof options === 'function' ? options : (cb ?? (() => {}))
    const opts = typeof options === 'function' ? {} : options
    if (this.own && keyId(pubKey) === keyId(this.own)) {
      const raw: Buffer | Error = this.own.sign(data, opts.hash)
      const signature = raw instanceof Error ? false : convertSignature(raw, this.own.type)
      return signature ? done(null, signature) : done(new Error('Could not sign with this key'))
    }
    if (!this.agents) return done(new Error('No key for this request'))
    this.agents.sign(pubKey, data, opts, done)
  }

  getStream(cb: GetStreamCallback): void {
    const protocol = new AgentProtocol(false)
    protocol.on('identities', (req) =>
      this.getIdentities((err, keys) => (err ? protocol.failureReply(req) : protocol.getIdentitiesReply(req, (keys ?? []) as ParsedKey[])))
    )
    protocol.on('sign', (req, pubKey, data, options) =>
      this.sign(pubKey, data, options, (err, signature) => (err || !signature ? protocol.failureReply(req) : protocol.signReply(req, signature)))
    )
    cb(null, protocol)
  }
}
