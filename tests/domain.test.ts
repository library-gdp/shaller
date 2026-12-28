import { test } from "node:test"
import assert from "node:assert/strict"
import {
  canAttach, canRecord, canSignUp, closeMeeting, reschedule, newMeeting,
} from "../apps/web/src/server/domain/meeting.ts"
import { evaluate, updateRule } from "../apps/web/src/server/domain/evaluation.ts"

const utc = (iso: string) => Date.parse(iso + "Z") / 1000
const member = { first_round: 1, excluded_from: null }
const rule = { enabled: true, n: 5, m: 2, rule_epoch: 1 }
const study = {
  ...rule, zone: "Asia/Seoul", weekday: 6, start_min: 600,
}
const now = utc("2026-01-09T23:00")
const first = newMeeting(study, now)

test("R06 local first start and strict next recurrence", () => {
  assert.equal(first.starts, utc("2026-01-10T01:00"))
  assert.equal(newMeeting(study, first.starts).starts, utc("2026-01-17T01:00"))
  assert.equal(newMeeting({ ...study, start_min: 0 }, first.starts).starts, utc("2026-01-16T15:00"))
  assert.throws(() => newMeeting({ ...study, weekday: 0 }, now))
  assert.throws(() => newMeeting({ ...study, start_min: 1440 }, now))
  assert.throws(() => newMeeting({ ...study, start_min: -1 }, now))
  assert.throws(() => newMeeting({ ...study, zone: "Bad/Zone" }, now))
  for (const zone of ["+09:00", "-05:00", "+09", "−05:00"]) {
    assert.throws(() => newMeeting({ ...study, zone }, now), RangeError)
  }
})

test("R06 DST changes preserve wall clock", () => {
  const sunday = newMeeting({ ...study, zone: "Europe/Berlin", weekday: 7, start_min: 240 },
    utc("2026-03-28T23:00"))
  assert.equal(sunday.starts, utc("2026-03-29T02:00"))
})

test("R13 the next weekly slot resolves a DST gap in local time", () => {
  const berlin = { ...study, zone: "Europe/Berlin", weekday: 7, start_min: 150 }
  const current = newMeeting(berlin, utc("2026-03-21T12:00"))
  const { next } = closeMeeting(current, berlin, utc("2026-03-22T12:00"))
  assert.equal(next.starts, utc("2026-03-29T01:30"))
  assert.equal(next.round_no, 2)
})

test("R08 direct change preserves responses, carry resets responses and uses snapshot", () => {
  const change = { kind: "change" as const, starts: utc("2026-01-12T10:00"), previousStarts: null }
  assert.throws(() => reschedule(first, study.zone, { ...change, previousStarts: change.starts }))
  const direct = reschedule(first, study.zone, change)
  assert.equal(direct.resetResponses, false)
  assert.equal(direct.starts, change.starts)
  const carried = reschedule({ ...first, ...direct }, study.zone, { kind: "carry" })
  assert.equal(carried.resetResponses, true)
  assert.equal(carried.starts, utc("2026-01-17T01:00"))
  assert.equal(carried.revision, 3)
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
  const { closed } = closeMeeting(first, study, now)
  assert.ok(!canSignUp(closed, now))
  assert.ok(!canAttach(closed, { signed_up: true, presented: false }))
  assert.ok(!canRecord(closed, member, self))
  assert.ok(canRecord(closed, { ...member, excluded_from: 2 }, admin))
  assert.ok(!canRecord(closed, { ...member, excluded_from: 1 }, admin))
  assert.ok(!canRecord(closed, { ...member, first_round: 2 }, admin))
})

test("R13 closure copies rule, generates one new regular slot after both start and closure", () => {
  const updated = { ...study, weekday: 1, rule_epoch: 2, n: 4 }
  const { closed, next } = closeMeeting(first, updated, now)
  assert.equal(closed.closed_at, now)
  assert.equal(closed.rule_epoch, 2)
  assert.equal(closed.n, 4)
  assert.equal(next.starts, utc("2026-01-12T01:00"))
  assert.equal(next.round_no, 2)
  assert.equal(closeMeeting(first, study, now).next.starts, utc("2026-01-17T01:00"))
  assert.equal(closeMeeting(first, updated, utc("2026-01-15T00:00")).next.starts, utc("2026-01-19T01:00"))
  assert.throws(() => closeMeeting(closed, study, now))
  assert.throws(() => reschedule(closed, study.zone, { kind: "carry" }))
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
