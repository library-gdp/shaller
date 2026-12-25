import { Temporal } from '@js-temporal/polyfill'
import type { Api } from './types.ts'
import type { Page } from '../contracts/common.ts'

export type Round = {
  id: number
  round_no: number
  starts: number
  ends: number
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
  deadline: number
  deadline_count: number | null
  decision: 'pending' | 'required' | 'sufficient' | 'proceed'
  minimum: number
  current_count: number
  participants: Participant[]
  materials: { member_id: number; id: string; filename: string | null; url: string | null }[]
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

export function scheduleChange(start: string, end: string, zone: string) {
  const parse = (value: string) => Temporal.PlainDateTime.from(value)
    .toZonedDateTime(zone, { disambiguation: 'reject' }).epochMilliseconds / 1000
  const starts = parse(start)
  const ends = parse(end)
  if (starts >= ends) throw new RangeError()
  return { kind: 'change', starts, ends }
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
