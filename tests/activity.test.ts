import test from 'node:test'
import assert from 'node:assert/strict'
import { Temporal } from '@js-temporal/polyfill'
import {
  allPages, displayDate, localInput, meetingPhase, monthRange, responseGroups, saveMaterial, scheduleChange,
  type Detail, type Participant,
} from '../packages/ui/rounds.ts'

test('시작 시각에 체크인을 우선하고 예정일보다 일찍 종료한 회차도 종료로 표시한다', () => {
  const round = { id: 9, round_no: 4, starts: 100, closed_at: null }
  assert.equal(meetingPhase(round, 99_999), 'upcoming')
  assert.equal(meetingPhase(round, 100_000), 'started')
  assert.equal(meetingPhase({ ...round, closed_at: 90 }, 95_000), 'closed')
})

test('참석 응답 명단은 실적과 독립적이고 현재 회차의 구성원만 포함한다', () => {
  const member: Participant = {
    nickname: '지우', member_id: 1, enrolled: true, response: 'yes', signed_up: true,
    attended: false, presented: false, title: null,
  }
  const groups = responseGroups([
    member,
    { ...member, member_id: 2, response: 'no', attended: true },
    { ...member, member_id: 3, response: null, presented: true },
    { ...member, member_id: 4, enrolled: false },
  ])
  assert.deepEqual(groups.map(g => [g.label, g.people.map(p => p.member_id)]),
    [['참석 예정', [1]], ['불참 예정', [2]], ['미응답', [3]]])
})

test('전송 응답을 잃은 자료는 같은 신청자의 같은 자료 ID가 확인될 때만 저장 완료로 처리한다', async () => {
  const id = crypto.randomUUID()
  const fields = new FormData()
  fields.set('id', id)
  fields.set('file', new File(['메모'], '발표.txt'))
  const round: Detail = {
    id: 7, round_no: 1, starts: 100, closed_at: null, version: 2, revision: 1,
    current_count: 0, participants: [], materials: [],
  }
  const material = { id, member_id: 4, filename: '발표.txt', url: null }
  const lost = Object.assign(new Error('응답 없음'), { status: 0 })
  const api = {
    async send() { throw lost },
    async get<T>(path: string) {
      assert.equal(path, 'meetings/7')
      return round as T
    },
  }
  const upload = () => saveMaterial(api, round, 4, fields, () => {})
  await assert.rejects(upload(), lost)
  round.materials = [{ ...material, member_id: 3 }, { ...material, id: crypto.randomUUID() }]
  await assert.rejects(upload(), lost)
  round.materials.push(material)
  assert.equal(await upload(), round)
  const conflict = Object.assign(new Error('충돌'), { status: 409 })
  api.send = async () => { throw conflict }
  await assert.rejects(upload(), conflict)
})

test('기기와 다른 스터디 시간대에서 자정과 연도를 넘는 일정을 표시하고 저장한다', () => {
  const zone = 'Asia/Seoul'
  const starts = Date.parse('2026-12-31T14:30:00Z') / 1000
  assert.equal(displayDate(starts + 3600, zone), '2027년 1월 1일 (금)')
  assert.equal(localInput(starts, zone), '2026-12-31T23:30')
  assert.deepEqual(scheduleChange(localInput(starts, zone), zone), { kind: 'change', starts })
})

test('서머타임 전환으로 시각이 모호하거나 존재하지 않으면 전송하지 않는다', () => {
  for (const start of ['2026-03-29T02:30', '2026-10-25T02:30']) {
    assert.throws(() => scheduleChange(start, 'Europe/Berlin'), RangeError)
  }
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
