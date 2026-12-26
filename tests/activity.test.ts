import test from 'node:test'
import assert from 'node:assert/strict'
import { Temporal } from '@js-temporal/polyfill'
import { allPages, displayDate, localInput, monthRange, scheduleChange } from '../packages/ui/rounds.ts'

test('기기와 다른 스터디 시간대에서 자정과 연도를 넘는 일정을 표시하고 저장한다', () => {
  const zone = 'Asia/Seoul'
  const starts = Date.parse('2026-12-31T14:30:00Z') / 1000
  const ends = starts + 3600
  assert.equal(displayDate(ends, zone), '2027년 1월 1일 (금)')
  assert.equal(localInput(starts, zone), '2026-12-31T23:30')
  assert.deepEqual(scheduleChange(localInput(starts, zone), localInput(ends, zone), zone), {
    kind: 'change', starts, ends,
  })
})

test('종료가 이르거나 서머타임 전환으로 시각이 모호하면 전송하지 않는다', () => {
  for (const [start, end] of [
    ['2026-01-01T21:00', '2026-01-01T21:00'],
    ['2026-02-01T21:00', '2026-02-01T19:00'],
    ['2026-03-29T02:30', '2026-03-29T03:30'],
    ['2026-10-25T01:30', '2026-10-25T02:30'],
  ]) assert.throws(() => scheduleChange(start, end, 'Europe/Berlin'), RangeError)
})

test('일요일부터 표시하는 달력에서 윤년 2월과 월 경계를 계산한다', () => {
  assert.deepEqual(monthRange(Temporal.PlainYearMonth.from('2024-02')), {
    path: 'meetings?from=2024-02-01&to=2024-02-29', offset: 4,
  })
  assert.equal(monthRange(Temporal.PlainYearMonth.from('2026-03')).offset, 0)
})

test('달력과 명단은 다음 페이지까지 불러오고 중간 오류는 빈 목록으로 바꾸지 않는다', async () => {
  for (const path of ['members', 'stats', 'meetings?from=2024-02-01&to=2024-02-29']) {
    const requests: string[] = []
    const api = {
      async get<T>(url: string) {
        requests.push(url)
        return {items: [requests.length], next: requests.length === 1 ? 100 : null} as T
      },
    }
    assert.deepEqual(await allPages<number>(api, path), [1, 2])
    const prefix = path + (path.includes('?') ? '&' : '?') + 'limit=100&cursor='
    assert.deepEqual(requests, [prefix + '0', prefix + '100'])
  }
  await assert.rejects(allPages({
    async get<T>(path: string) {
      if (path.endsWith('cursor=100')) throw new Error('연결 실패')
      return { items: [1], next: 100 } as T
    },
  }, 'members'), /연결 실패/)
})
