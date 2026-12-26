import { Temporal } from "@js-temporal/polyfill"
import type { Rule } from "./evaluation.ts"

export type Schedule = {
  weekday: number
  start_min: number
  end_min: number
  lead_min: number
  minimum: number
}

export type Meeting = Schedule & {
  round_no: number
  starts: number
  ends: number
  deadline: number
  deadline_count: number | null
  decision: "pending" | "sufficient" | "required" | "proceed"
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
  // Add in local clock time (including 24:00), then resolve DST with Temporal's compatible policy.
  // The first slot may have elapsed and the following week may lose its duration in a DST gap.
  for (const days of [0, 7, 14]) {
    const at = (minutes: number) =>
      midnight.add({ days, minutes }).toZonedDateTime(zone).epochMilliseconds / 1000
    const starts = at(schedule.start_min)
    const ends = at(schedule.end_min)
    if (starts > after && ends > starts) return { starts, ends }
  }
  throw new RangeError("invalid schedule")
}

export function newMeeting(study: Schedule & { zone: string }, after: number, round_no = 1): Meeting {
  const { weekday, start_min, end_min, lead_min, minimum, zone } = study
  if (![weekday, start_min, end_min, lead_min, minimum, lead_min * 60].every(Number.isSafeInteger)
      || weekday < 1 || weekday > 7 || start_min < 0 || start_min >= end_min
      || end_min > 1440 || lead_min < 0 || minimum < 1) {
    throw new RangeError("invalid schedule")
  }
  const { starts, ends } = regular(study, zone, after, false)
  return {
    weekday, start_min, end_min, lead_min, minimum, round_no, starts, ends,
    deadline: starts - lead_min * 60, deadline_count: null, decision: "pending",
    revision: 1, closed_at: null,
  }
}

// Commit this snapshot even when a subsequent command is rejected.
export function assessDeadline(meeting: Meeting, now: number, currentYes: number): Meeting {
  if (meeting.closed_at !== null || meeting.decision !== "pending" || now < meeting.deadline) return meeting
  return {
    ...meeting, deadline_count: currentYes,
    decision: currentYes >= meeting.minimum ? "sufficient" : "required",
  }
}

export type Decision =
  | { kind: "proceed" }
  | { kind: "carry" }
  | { kind: "change"; starts: number; ends: number; previousStarts: number | null }

export function decide(meeting: Meeting, zone: string, action: Decision, now: number, currentYes: number)
  : { meeting: Meeting; resetResponses: boolean } {
  if (meeting.closed_at !== null) throw new Error("already closed")
  const snapshot = assessDeadline(meeting, now, currentYes)
  if (action.kind === "proceed") {
    if (snapshot.decision !== "required") throw new Error("decision not required")
    return { meeting: { ...snapshot, decision: "proceed" }, resetResponses: false }
  }
  const resetResponses = action.kind === "carry"
  const { starts, ends } = action.kind === "carry"
    ? regular(meeting, zone, meeting.starts, true) : action
  if (!Number.isSafeInteger(starts) || !Number.isSafeInteger(ends) || ends <= starts
      || (action.kind === "change" && action.previousStarts !== null && starts <= action.previousStarts)) {
    throw new RangeError("invalid meeting time")
  }
  const updated: Meeting = {
    ...meeting, starts, ends, deadline: starts - meeting.lead_min * 60,
    decision: "pending", deadline_count: null, revision: meeting.revision + 1,
  }
  return { meeting: assessDeadline(updated, now, resetResponses ? 0 : currentYes), resetResponses }
}

export function closeMeeting(meeting: Meeting, study: Schedule & Rule & { zone: string },
                             now: number, currentYes: number) {
  if (meeting.closed_at !== null) throw new Error("already closed")
  const snapshot = assessDeadline(meeting, now, currentYes)
  if (snapshot.decision === "required") throw new Error("decision required")
  const { enabled, n, m, rule_epoch } = study
  return {
    closed: { ...snapshot, closed_at: now, enabled, n, m, rule_epoch },
    next: newMeeting(study, Math.max(meeting.ends, now), meeting.round_no + 1),
  }
}
