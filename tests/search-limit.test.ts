import { describe, expect, test } from 'bun:test'
import config from '../cloudflare.config'
import { SEARCH_RATE } from '../src/server/constants'
import { admitSearch, clientKey } from '../src/server/search-limit'
import { countingLimiter, from } from './limiter'

const request = (address?: string) =>
  new Request('https://drdb.test/', address === undefined ? undefined : from(address))

test('the Worker counts searches at the rate that a refused client is told', () => {
  expect(config.worker.env.SEARCH_LIMITER.simple).toEqual(SEARCH_RATE)
})

describe('clientKey', () => {
  test('is an IPv4 address itself', () => {
    expect(clientKey('203.0.113.7')).toBe('203.0.113.7')
    expect(clientKey('203.0.113.8')).not.toBe(clientKey('203.0.113.7'))
  })

  test('is the /64 of an IPv6 address, however it is written', () => {
    const key = '2001:db8:12:3400::/64'
    for (const address of [
      '2001:db8:12:3400::1',
      '2001:db8:12:3400:ffff:ffff:ffff:ffff',
      '2001:0DB8:0012:3400:0000:0000:0000:0001',
      '2001:db8:12:3400:1::',
      '2001:db8:12:3400::',
    ]) {
      expect(clientKey(address)).toBe(key)
    }
    expect(clientKey('2001:db8:12:3401::1')).toBe('2001:db8:12:3401::/64')
    expect(clientKey('2001:db8::1')).toBe('2001:db8:0:0::/64')
    expect(clientKey('::1')).toBe('0:0:0:0::/64')
    expect(clientKey('2001:db8::12:3400:0:0:1')).toBe('2001:db8:0:12::/64')
  })

  test('is the IPv4 address written into an IPv6 one', () => {
    expect(clientKey('::ffff:203.0.113.7')).toBe('203.0.113.7')
    expect(clientKey('64:ff9b::203.0.113.8')).toBe('203.0.113.8')
  })
})

describe('admitSearch', () => {
  test('refuses a client past the limit, and no other', async () => {
    const { limiter } = countingLimiter(2)
    const admit = (address: string) => admitSearch(limiter, request(address))
    expect(await admit('203.0.113.7')).toBe(true)
    expect(await admit('203.0.113.7')).toBe(true)
    expect(await admit('203.0.113.7')).toBe(false)
    expect(await admit('203.0.113.7')).toBe(false)
    expect(await admit('203.0.113.8')).toBe(true)
  })

  test('counts the addresses of one IPv6 /64 as one client', async () => {
    const { limiter, counts } = countingLimiter(2)
    const admit = (address: string) => admitSearch(limiter, request(address))
    expect(await admit('2001:db8:12:3400::1')).toBe(true)
    expect(await admit('2001:db8:12:3400:a:b:c:d')).toBe(true)
    expect(await admit('2001:db8:12:3400::2')).toBe(false)
    expect(await admit('2001:db8:12:3401::1')).toBe(true)
    expect([...counts]).toEqual([
      ['2001:db8:12:3400::/64', 2],
      ['2001:db8:12:3401::/64', 1],
    ])
  })

  test('admits every search without an address, counting none', async () => {
    const { limiter, counts } = countingLimiter(1)
    expect(await admitSearch(limiter, request())).toBe(true)
    expect(await admitSearch(limiter, request())).toBe(true)
    expect(counts.size).toBe(0)
  })

  test('admits every search without a limiter', async () => {
    expect(await admitSearch(undefined, request('203.0.113.7'))).toBe(true)
  })

  test('admits the search when the limiter fails', async () => {
    const error = console.error
    const logged: unknown[][] = []
    console.error = (...args: unknown[]) => void logged.push(args)
    try {
      const failing = { limit: () => Promise.reject(new Error('unavailable')) }
      expect(await admitSearch(failing, request('203.0.113.7'))).toBe(true)
      expect(logged).toHaveLength(1)
    } finally {
      console.error = error
    }
  })
})
