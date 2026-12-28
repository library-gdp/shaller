import { Temporal } from "@js-temporal/polyfill"
import type { Rule } from "./evaluation.ts"

export type Schedule = {
  weekday: number
  start_min: number
}

export type Meeting = Schedule & {
  round_no: number
  starts: number
  revision: number
  closed_at: number | null
}

export type Membership = { first_round: number; excluded_from: number | null }

export function enrolled(member: Membership, round: number) {
  return member.first_round <= round && (member.excluded_from === null || round < member.excluded_from)
}

export function canRecord(meeting: Meeting, target: Membership, actor: { admin: boolean; self: boolean }) {
  return enrolled(target, meeting.round_no) && (actor.admin || (actor.self && meeting.closed_at === null))
}

export function canSignUp(meeting: Meeting, now: number) {
  return meeting.closed_at === null && now < meeting.starts
}

export function canAttach(meeting: Meeting, own: { signed_up: boolean; presented: boolean }) {
  return meeting.closed_at === null && own.signed_up && !own.presented
}

export function localDate(seconds: number, zone: string) {
  if (/^[+−-]/.test(zone)) throw new RangeError("expected an IANA time zone")
  return Temporal.Instant.fromEpochMilliseconds(seconds * 1000).toZonedDateTimeISO(zone).toPlainDate()
}

function regular(schedule: Schedule, zone: string, after: number, followingDay: boolean) {
  const day = localDate(after, zone)
  const distance = (schedule.weekday - day.dayOfWeek + 7) % 7
  const midnight = day.add({ days: distance || (followingDay ? 7 : 0) }).toPlainDateTime()
  // Resolve each local clock time separately so a DST change keeps the weekly slot.
  for (const days of [0, 7]) {
    const starts = midnight.add({ days, minutes: schedule.start_min }).toZonedDateTime(zone).epochMilliseconds / 1000
    if (starts > after) return starts
  }
  throw new RangeError("invalid schedule")
}

export function newMeeting(study: Schedule & { zone: string }, after: number, round_no = 1): Meeting {
  const { weekday, start_min, zone } = study
  if (![weekday, start_min].every(Number.isSafeInteger)
      || weekday < 1 || weekday > 7 || start_min < 0 || start_min >= 1440) {
    throw new RangeError("invalid schedule")
  }
  return {
    weekday, start_min, round_no, starts: regular(study, zone, after, false),
    revision: 1, closed_at: null,
  }
}

export type ScheduleChange =
  | { kind: "carry" }
  | { kind: "change"; starts: number; previousStarts: number | null }

export function reschedule(meeting: Meeting, zone: string, action: ScheduleChange) {
  if (meeting.closed_at !== null) throw new Error("already closed")
  const starts = action.kind === "carry" ? regular(meeting, zone, meeting.starts, true) : action.starts
  if (!Number.isSafeInteger(starts)
      || (action.kind === "change" && action.previousStarts !== null && starts <= action.previousStarts)) {
    throw new RangeError("invalid meeting time")
  }
  return { starts, revision: meeting.revision + 1, resetResponses: action.kind === "carry" }
}

export function closeMeeting(meeting: Meeting, study: Schedule & Rule & { zone: string }, now: number) {
  if (meeting.closed_at !== null) throw new Error("already closed")
  const { enabled, n, m, rule_epoch } = study
  return {
    closed: { ...meeting, closed_at: now, enabled, n, m, rule_epoch },
    next: newMeeting(study, Math.max(meeting.starts, now), meeting.round_no + 1),
  }
}
