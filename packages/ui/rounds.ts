import { Temporal } from '@js-temporal/polyfill'
import type { Api } from './types.ts'
import type { Page } from '../contracts/common.ts'

export type Round = {
  id: number
  round_no: number
  starts: number
  closed_at: number | null
}
export type RecordFlags = { attended: boolean; presented: boolean }
export type Talk = RecordFlags & Omit<Round, 'id'> & {
  member_id: number
  meeting_id: number
  title: string | null
  nickname: string
  signed_up: boolean
}
export type Participant = RecordFlags & {
  member_id: number
  nickname: string
  enrolled: boolean
  response: 'yes' | 'no' | null
  title: string | null
  signed_up: boolean
}
export type Detail = Round & {
  version: number
  revision: number
  current_count: number
  participants: Participant[]
  materials: { member_id: number; id: string; filename: string | null; url: string | null }[]
}

export function meetingPhase(round: Round, nowMs: number) {
  if (round.closed_at !== null) return 'closed'
  return nowMs < round.starts * 1000 ? 'upcoming' : 'started'
}

export function responseGroups(people: Participant[]) {
  const enrolled = people.filter(p => p.enrolled)
  return [
    { label: '참석 예정', people: enrolled.filter(p => p.response === 'yes') },
    { label: '불참 예정', people: enrolled.filter(p => p.response === 'no') },
    { label: '미응답', people: enrolled.filter(p => p.response === null) },
  ]
}

export async function saveMaterial(
  api: Pick<Api, 'get' | 'send'>, round: Detail, memberId: number, fields: FormData, progress: (n: number) => void,
) {
  const path = 'meetings/' + round.id
  const id = String(fields.get('id'))
  const body = fields.has('file') ? fields : { id, url: String(fields.get('url')).trim() }
  try {
    await api.send('POST', path + '/materials', body, round.version, progress)
  } catch (error) {
    // A lost POST response can hide a committed upload. Never match on filename alone.
    if ((error as { status?: number }).status !== 0) throw error
    const latest = await api.get<Detail>(path)
    if (!latest.materials.some(m => m.id === id && m.member_id === memberId)) throw error
    return latest
  }
  return api.get<Detail>(path)
}

export function local(seconds: number, zone: string) {
  return Temporal.Instant.fromEpochMilliseconds(seconds * 1000).toZonedDateTimeISO(zone)
}

export function displayDate(seconds: number, zone: string) {
  const d = local(seconds, zone)
  return d.year + '년 ' + d.month + '월 ' + d.day + '일 (' + '월화수목금토일'[d.dayOfWeek - 1] + ')'
}

export function localInput(seconds: number, zone: string) {
  return local(seconds, zone).toPlainDateTime().toString({ smallestUnit: 'minute' })
}

export function scheduleChange(start: string, zone: string) {
  const starts = Temporal.PlainDateTime.from(start)
    .toZonedDateTime(zone, { disambiguation: 'reject' }).epochMilliseconds / 1000
  return { kind: 'change', starts }
}

export function monthRange(month: Temporal.PlainYearMonth) {
  const first = month.toPlainDate({ day: 1 })
  const last = month.toPlainDate({ day: month.daysInMonth })
  return { path: 'meetings?from=' + first.toString() + '&to=' + last.toString(), offset: first.dayOfWeek % 7 }
}

export async function allPages<T>(api: Pick<Api, 'get'>, path: string) {
  const items: T[] = []
  let cursor: number | null = 0
  while (cursor !== null) {
    const page: Page<T> = await api.get(path + (path.includes('?') ? '&' : '?') + 'limit=100&cursor=' + cursor)
    items.push(...page.items)
    cursor = page.next
  }
  return items
}
