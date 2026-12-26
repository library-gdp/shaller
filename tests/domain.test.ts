import { test } from "node:test"
import assert from "node:assert/strict"
import {
  assessDeadline, canAttach, canRecord, canSignUp, closeMeeting, decide, newMeeting,
} from "../apps/web/src/server/domain/meeting.ts"
import { evaluate, updateRule } from "../apps/web/src/server/domain/evaluation.ts"

const utc = (iso: string) => Date.parse(iso + "Z") / 1000
const member = { first_round: 1, excluded_from: null }
const rule = { enabled: true, n: 5, m: 2, rule_epoch: 1 }
const study = {
  ...rule, zone: "Asia/Seoul", weekday: 6, start_min: 600, end_min: 720, lead_min: 180, minimum: 3,
}
const now = utc("2026-01-09T23:00")
const first = newMeeting(study, now)

test("R06 local first start, deadline, 24:00 and strict next recurrence", () => {
  assert.equal(first.starts, utc("2026-01-10T01:00"))
  assert.equal(first.deadline, utc("2026-01-09T22:00"))
  assert.equal(newMeeting({ ...study, end_min: 1440 }, first.starts).ends, utc("2026-01-17T15:00"))
  assert.throws(() => newMeeting({ ...study, weekday: 0 }, now))
  assert.throws(() => newMeeting({ ...study, end_min: 600 }, now))
  assert.throws(() => newMeeting({ ...study, minimum: 0 }, now))
  assert.throws(() => newMeeting({ ...study, lead_min: -1 }, now))
  assert.throws(() => newMeeting({ ...study, zone: "Bad/Zone" }, now))
  for (const zone of ["+09:00", "-05:00", "+09", "−05:00"]) {
    assert.throws(() => newMeeting({ ...study, zone }, now), RangeError)
  }
})

test("R06 DST changes preserve wall clock while lead is elapsed minutes", () => {
  const sunday = newMeeting({ ...study, zone: "Europe/Berlin", weekday: 7, start_min: 240 },
    utc("2026-03-28T23:00"))
  assert.equal(sunday.starts, utc("2026-03-29T02:00"))
  assert.equal(sunday.deadline, utc("2026-03-28T23:00"))
})

test("R13 closure skips a collapsed DST slot after this week’s slot elapsed", () => {
  const berlin = { ...study, zone: "Europe/Berlin", weekday: 7, start_min: 150, end_min: 210 }
  const current = newMeeting(berlin, utc("2026-03-21T12:00"))
  const { next } = closeMeeting(current, berlin, utc("2026-03-22T12:00"), 3)
  assert.equal(next.starts, utc("2026-04-05T00:30"))
  assert.equal(next.ends, utc("2026-04-05T01:30"))
  assert.equal(next.round_no, 2)
})

test("R07–08 freeze deadline count before later response, require explicit decision", () => {
  assert.equal(assessDeadline(first, first.deadline - 1, 0), first)
  const required = assessDeadline(first, first.deadline, 2)
  assert.equal(required.decision, "required")
  assert.equal(assessDeadline(required, now, 3).deadline_count, 2)
  assert.throws(() => closeMeeting(required, study, now, 3), /decision required/)
  assert.throws(() => closeMeeting(first, study, now, 2), /decision required/)
  const { meeting } = decide(required, study.zone, { kind: "proceed" }, now, 3)
  assert.equal(meeting.decision, "proceed")
  assert.equal(closeMeeting(meeting, study, now, 3).closed.deadline_count, 2)
  const sufficient = assessDeadline(first, now, 3)
  assert.equal(sufficient.decision, "sufficient")
  assert.equal(closeMeeting(sufficient, study, now, 1).closed.deadline_count, 3)
  assert.throws(() => decide(sufficient, study.zone, { kind: "proceed" }, now, 1))
})

test("R08 direct change preserves responses, carry resets responses and uses snapshot", () => {
  const sufficient = assessDeadline(first, now, 3)
  const change = { kind: "change" as const, starts: utc("2026-01-12T10:00"),
    ends: utc("2026-01-12T11:00"), previousStarts: null }
  assert.throws(() => decide(first, study.zone, { ...change, previousStarts: change.starts }, now, 3))
  assert.throws(() => decide(first, study.zone, { ...change, ends: change.starts }, now, 3))
  const direct = decide(sufficient, study.zone, change, now, 3)
  assert.equal(direct.resetResponses, false)
  assert.equal(direct.meeting.deadline, change.starts - 10800)
  assert.equal(direct.meeting.decision, "pending")
  assert.equal(direct.meeting.deadline_count, null)
  const carried = decide(direct.meeting, study.zone, { kind: "carry" }, now, 3)
  assert.equal(carried.resetResponses, true)
  assert.equal(carried.meeting.round_no, 1)
  assert.equal(carried.meeting.starts, utc("2026-01-17T01:00"))
  assert.equal(carried.meeting.revision, 3)
  assert.equal(carried.meeting.minimum, 3)
  const late = decide(first, study.zone, { kind: "carry" }, carried.meeting.deadline, 3)
  assert.equal(late.meeting.deadline_count, 0)
  assert.equal(late.meeting.decision, "required")
})

test("R09–14 own signup/material timing, attendance independent of time, admin corrections", () => {
  assert.equal(canSignUp(first, first.starts - 1), true)
  assert.equal(canSignUp(first, first.starts), false)
  assert.equal(canAttach(first, { signed_up: true, presented: false }), true)
  assert.equal(canAttach(first, { signed_up: true, presented: true }), false)
  assert.equal(canAttach(first, { signed_up: false, presented: false }), false)
  const self = { admin: false, self: true }
  const admin = { admin: true, self: false }
  assert.ok(canRecord(first, member, self))
  assert.ok(!canRecord(first, member, { admin: false, self: false }))
  assert.ok(canRecord(first, member, admin))
  const { closed } = closeMeeting(first, study, first.deadline - 1, 0)
  assert.ok(!canSignUp(closed, now))
  assert.ok(!canAttach(closed, { signed_up: true, presented: false }))
  assert.ok(!canRecord(closed, member, self))
  assert.ok(canRecord(closed, { ...member, excluded_from: 2 }, admin))
  assert.ok(!canRecord(closed, { ...member, excluded_from: 1 }, admin))
  assert.ok(!canRecord(closed, { ...member, first_round: 2 }, admin))
})

test("R13 closure copies rule, generates one new regular slot after both end and closure", () => {
  const updated = { ...study, weekday: 1, minimum: 4, rule_epoch: 2, n: 4 }
  const { closed, next } = closeMeeting(first, updated, now, 3)
  assert.equal(closed.closed_at, now)
  assert.equal(closed.rule_epoch, 2)
  assert.equal(closed.n, 4)
  assert.equal(next.starts, utc("2026-01-12T01:00"))
  assert.equal(next.minimum, 4)
  assert.equal(next.round_no, 2)
  assert.equal(closeMeeting(first, study, first.deadline - 1, 0).next.starts, utc("2026-01-17T01:00"))
  assert.equal(closeMeeting(first, updated, utc("2026-01-15T00:00"), 3).next.starts, utc("2026-01-19T01:00"))
  assert.throws(() => closeMeeting(closed, study, now, 3))
  assert.throws(() => decide(closed, study.zone, { kind: "carry" }, now, 3))
})

const history = Array.from({ length: 11 }, (_, i) => ({
  ...rule, round_no: i + 1, starts: first.starts + i * 604800, attended: true, presented: i === 6,
}))

test("R14–16 replay N=5 M=2 in round order including correction and reset", () => {
  const stats = (rows: typeof history) => evaluate(member, rows, rule, study.zone, now)
  assert.deepEqual(history.map((_, i) => stats(history.slice(0, i + 1)).warnings),
    [0, 0, 0, 0, 1, 2, 0, 0, 0, 0, 1])
  assert.deepEqual(stats(history).warningRounds, [5, 6, 11])
  assert.equal(stats(history).attendances, 11)
  assert.equal(stats(history).presentations, 1)
  const corrected = history.map(r => r.round_no === 9 ? { ...r, presented: true } : r).reverse()
  assert.equal(stats(corrected).warnings, 0)
  assert.deepEqual(stats(corrected).warningRounds, [5, 6])
  assert.equal(stats(corrected).presentations, 2)
})

test("R15 epoch changes, absence, disabled settings, preview do not rewrite totals", () => {
  const off = updateRule(rule, { ...rule, enabled: false })
  assert.equal(off.rule_epoch, 2)
  assert.equal(updateRule(off, { ...off, n: 6 }).rule_epoch, 2)
  assert.equal(updateRule(rule, { ...rule, n: 6 }).rule_epoch, 2)
  assert.equal(updateRule(rule, { ...rule, m: 1 }).rule_epoch, 2)
  assert.throws(() => updateRule(rule, { ...rule, m: 6 }))
  const on = updateRule(off, rule)
  assert.equal(on.rule_epoch, 3)
  const four = history.slice(0, 4)
  assert.ok(evaluate(member, four, rule, study.zone, now).preview)
  assert.ok(!evaluate(member, four, on, study.zone, now).preview)
  assert.ok(evaluate(member, four, { ...on, n: 1, m: 1 }, study.zone, now).preview)
  const absent = { ...history[5]!, attended: false, presented: true }
  const rows = [...history.slice(0, 5), absent]
  const stats = evaluate(member, rows, off, study.zone, now)
  assert.equal(stats.attendances, 5)
  assert.equal(stats.presentations, 1)
  assert.equal(stats.warnings, 1)
  assert.equal(stats.preview, false)
  assert.equal(evaluate(member, [...rows, { ...history[6]!, ...off }], on, study.zone, now).warnings, 0)
})

test("R16 local date difference, empty history and membership boundary", () => {
  assert.deepEqual(evaluate(member, [], rule, study.zone, now), {
    attendances: 0, presentations: 0, daysSincePresentation: null, warnings: 0, preview: false, warningRounds: [],
  })
  const one = { ...rule, n: 1, m: 1 }
  const departed = { first_round: 2, excluded_from: 3 }
  const stats = evaluate(departed, history.slice(0, 3).map(r => ({ ...r, ...one })), one, study.zone, now)
  assert.deepEqual(stats.warningRounds, [2])
  assert.equal(stats.preview, false)
  assert.equal(stats.attendances, 3)
  const talk = [{ ...history[0]!, presented: true }]
  assert.equal(evaluate(member, talk, rule, study.zone, utc("2026-01-12T15:00")).daysSincePresentation, 3)
})
