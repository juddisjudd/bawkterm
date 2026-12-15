import type { LookupAddress } from 'node:dns'
import { lookup } from 'node:dns/promises'
import { connect, isIP, type Socket } from 'node:net'

// RFC 8305's delay between attempts; Node's own fallback drops an attempt after 250 ms, which fails slow links whose other family is broken
const STAGGER_MS = 250

export interface OpenOptions {
  timeoutMs: number
  signal?: AbortSignal
}

const failure = (message: string, code: string): NodeJS.ErrnoException => Object.assign(new Error(message), { code })

async function resolveHost(host: string, { timeoutMs, signal }: OpenOptions): Promise<LookupAddress[]> {
  const family = isIP(host)
  if (family) return [{ address: host, family }]
  let timer: NodeJS.Timeout | undefined
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      lookup(host, { all: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(failure(`Looking up ${host} took too long`, 'EAI_AGAIN')), timeoutMs)
        onAbort = () => reject(signal!.reason)
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    ])
  } finally {
    clearTimeout(timer)
    if (onAbort) signal?.removeEventListener('abort', onAbort)
  }
}

function interleave(addresses: LookupAddress[]): LookupAddress[] {
  const first = addresses.filter((a) => a.family === addresses[0].family)
  const other = addresses.filter((a) => a.family !== addresses[0].family)
  return Array.from({ length: Math.max(first.length, other.length) }, (_, i) => [first[i], other[i]])
    .flat()
    .filter((a): a is LookupAddress => !!a)
}

function race(addresses: LookupAddress[], port: number, { timeoutMs, signal }: OpenOptions): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const order = interleave(addresses)
    const attempts = new Set<Socket>()
    const errors: NodeJS.ErrnoException[] = []
    let next = 0
    let stagger: NodeJS.Timeout | undefined
    let settled = false

    const finish = (err: Error | null, winner?: Socket): void => {
      if (settled) return
      settled = true
      clearTimeout(stagger)
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      for (const s of attempts) if (s !== winner) s.destroy()
      if (winner) resolve(winner)
      else reject(err)
    }
    const onAbort = (): void => finish(signal!.reason)
    const timer = setTimeout(() => finish(failure(`No answer within ${timeoutMs / 1000} seconds`, 'ETIMEDOUT')), timeoutMs)

    const start = (): void => {
      clearTimeout(stagger)
      if (next >= order.length) {
        if (!attempts.size) finish(errors.find((e) => e.code === 'ECONNREFUSED') ?? errors[0])
        return
      }
      const { address, family } = order[next++]
      const socket = connect({ host: address, port, family })
      attempts.add(socket)
      const onError = (err: NodeJS.ErrnoException): void => {
        attempts.delete(socket)
        socket.destroy()
        errors.push(err)
        if (!settled) start()
      }
      socket.once('error', onError)
      socket.once('connect', () => {
        socket.removeListener('error', onError)
        finish(null, socket)
      })
      stagger = setTimeout(start, STAGGER_MS)
    }

    if (signal?.aborted) {
      finish(signal.reason)
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    start()
  })
}

export async function openTcp(host: string, port: number, options: OpenOptions): Promise<Socket> {
  options.signal?.throwIfAborted()
  const addresses = await resolveHost(host, options)
  options.signal?.throwIfAborted()
  if (!addresses.length) throw failure(`${host} has no addresses`, 'ENOTFOUND')
  return race(addresses, port, options)
}
