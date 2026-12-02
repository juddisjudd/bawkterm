import type { Socket } from 'node:net'
import type { Host, HostReach } from '@shared/types'
import { openTcp } from './tcp'

const CONNECT_MS = 5000
const GREETING_MS = 5000
const RETRY_AFTER_MS = 1500
// every check is a connection sshd sees closed without a login, and some servers ban addresses that do that often
const UP_FOR_MS = 5 * 60_000
const AT_ONCE = 8

const REASONS: Record<string, string> = {
  ECONNREFUSED: 'nothing is listening on that port',
  ENOTFOUND: 'the name does not resolve',
  EAI_AGAIN: 'the name does not resolve',
  EHOSTUNREACH: 'no route to the host',
  ENETUNREACH: 'no route to the network',
  ECONNRESET: 'the connection was reset',
  ETIMEDOUT: `no answer within ${CONNECT_MS / 1000} seconds`
}
const NO_RETRY = new Set(['ECONNREFUSED', 'ENOTFOUND'])

interface Attempt {
  reach: HostReach
  retry: boolean
}

const serverOf = (address: string, port: number): string => `${address.toLowerCase()}:${port}`
const checkOf = (h: Host): string => `${h.kind}:${serverOf(h.address, h.port)}`

const live = new Map<string, number>()

// an open SSH connection already proves the server answers, so it is not checked again
export function trackLive(address: string, port: number, client: { once(event: 'close', listener: () => void): unknown }): void {
  const key = serverOf(address, port)
  live.set(key, (live.get(key) ?? 0) + 1)
  client.once('close', () => {
    const left = (live.get(key) ?? 1) - 1
    if (left > 0) live.set(key, left)
    else live.delete(key)
  })
}

function greeting(socket: Socket): Promise<Attempt | null> {
  return new Promise((resolve) => {
    let text = ''
    let settled = false
    const done = (result: Attempt | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const portOnly = (reason: string): Attempt => ({ reach: { state: 'port-only', reason }, retry: true })
    const timer = setTimeout(() => done(portOnly(`no SSH greeting within ${GREETING_MS / 1000} seconds`)), GREETING_MS)
    socket.on('data', (chunk: Buffer) => {
      text += chunk.toString('latin1')
      if (/^SSH-/m.test(text)) done(null)
      else if (text.length > 8192) done({ reach: { state: 'port-only', reason: 'something other than an SSH server answers' }, retry: false })
    })
    const closed = (): void => done(portOnly('the server closed the connection before greeting, so it may be limiting connections from you'))
    socket.once('close', closed)
    socket.once('error', closed)
  })
}

async function check(h: Host): Promise<Attempt> {
  const started = Date.now()
  let socket: Socket
  try {
    socket = await openTcp(h.address, h.port, { timeoutMs: CONNECT_MS })
  } catch (err) {
    const { code = '', message } = err as NodeJS.ErrnoException
    return { reach: { state: 'down', reason: REASONS[code] ?? message }, retry: !NO_RETRY.has(code) }
  }
  const ms = Date.now() - started
  try {
    return (h.kind === 'ssh' ? await greeting(socket) : null) ?? { reach: { state: 'up', ms }, retry: false }
  } finally {
    socket.destroy()
  }
}

// one lost packet or a busy server should not paint a host as down
async function checkTwice(h: Host): Promise<HostReach> {
  const first = await check(h)
  if (!first.retry) return first.reach
  await new Promise((r) => setTimeout(r, RETRY_AFTER_MS))
  return (await check(h)).reach
}

const results = new Map<string, { reach: HostReach; at: number }>()
const running = new Map<string, Promise<HostReach>>()

function reachOf(h: Host): Promise<HostReach> {
  if (h.kind === 'ssh' && live.has(serverOf(h.address, h.port))) return Promise.resolve({ state: 'up', live: true })
  const key = checkOf(h)
  const known = results.get(key)
  if (known?.reach.state === 'up' && Date.now() - known.at < UP_FOR_MS) return Promise.resolve(known.reach)
  let pending = running.get(key)
  if (!pending) {
    pending = checkTwice(h)
      .then((reach) => {
        results.set(key, { reach, at: Date.now() })
        return reach
      })
      .finally(() => running.delete(key))
    running.set(key, pending)
  }
  return pending
}

// only saved hosts are checked, so the window cannot point this at arbitrary addresses
export async function probeHosts(hosts: Host[]): Promise<Record<string, HostReach>> {
  const targets = hosts.filter((h) => h.address && !h.jumpHostId)
  // one connection per server however many hosts name it: sshd blocks an address that keeps connecting without logging in
  const servers = [...new Map(targets.map((h) => [checkOf(h), h])).values()]
  const wanted = new Set(servers.map(checkOf))
  for (const key of results.keys()) if (!wanted.has(key)) results.delete(key)
  const reach = new Map<string, HostReach>()
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < servers.length) {
      const host = servers[next++]
      reach.set(checkOf(host), await reachOf(host))
    }
  }
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, servers.length) }, worker))
  return Object.fromEntries(targets.map((h) => [h.id, reach.get(checkOf(h))!]))
}
