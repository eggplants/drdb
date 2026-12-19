import { expect, test } from 'bun:test'
import { listCircles, searchWorks } from '../src/server/repository'
import { WorkSearchQuery } from '../src/server/schemas'
import { type FixtureWork, createFixtureDb } from './fixture'

const work = (id: string, date: string, circle: string | null): FixtureWork => ({
  id,
  name: `作品${id}`,
  circle,
  maker: 'RG00009',
  age: 1,
  date,
  price: 110,
  dl: 1,
  rate: null,
  genres: [],
  actors: [],
})

test('names a work without a circle name after its circle’s latest one', async () => {
  const db = createFixtureDb([
    work('RJ02000001', '2025-01-01 00:00:00', '旧名'),
    work('RJ02000002', '2026-01-01 00:00:00', '新名'),
    work('RJ02000003', '2026-12-01 00:00:00', null),
  ])
  const { items } = await searchWorks(db, WorkSearchQuery.parse({ q: '新名' }))
  expect(items.map(w => [w.product_id, w.circle])).toEqual([
    ['RJ02000003', '新名'],
    ['RJ02000002', '新名'],
  ])
  expect((await listCircles(db, { limit: 10 })).items).toEqual([
    { name: '新名', maker_id: 'RG00009', count: 3 },
  ])
})
