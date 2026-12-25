import { enrolled, localDate, type Membership } from "./meeting.ts"

type Settings = { enabled: boolean; n: number; m: number }
export type Rule = Settings & { rule_epoch: number }

export function updateRule(previous: Rule | null, settings: Settings): Rule {
  const { enabled, n, m } = settings
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(m) || m < 1 || m > n) {
    throw new RangeError("invalid rule")
  }
  const changed = previous && (previous.enabled !== enabled
    || (enabled && (previous.n !== n || previous.m !== m)))
  return { enabled, n, m, rule_epoch: (previous?.rule_epoch ?? 1) + Number(!!changed) }
}

type Round = Rule & {
  round_no: number
  starts: number
  attended: boolean
  presented: boolean
}

type State = { epoch: number; warnings: number; recent: boolean[] }

function advance(state: State, rule: Rule, attended: boolean, presented: boolean) {
  const epoch = rule.rule_epoch
  const prior = state.epoch === epoch ? state : { epoch, warnings: 0, recent: [] }
  if (!rule.enabled || !attended) return { state: prior, warned: false }
  if (prior.warnings && presented) {
    return { state: { epoch, warnings: 0, recent: [true] }, warned: false }
  }
  const recent = [...prior.recent, presented].slice(-rule.n)
  const warned = recent.length === rule.n && recent.filter(Boolean).length < rule.m
  return { state: { epoch, warnings: prior.warnings + Number(warned), recent }, warned }
}

// Include every closed round, even those with no participation row (both flags false).
export function evaluate(member: Membership, closed: readonly Round[], current: Rule, zone: string, now: number) {
  let state: State = { epoch: 0, warnings: 0, recent: [] }
  let attendances = 0
  let presentations = 0
  let last: number | null = null
  const warningRounds: number[] = []
  const rounds = [...closed].sort((a, b) => a.round_no - b.round_no)
  for (const round of rounds) {
    // A participant leaving before closure keeps actual activity but receives no new warning.
    if (round.attended) attendances++
    if (round.presented) {
      presentations++
      last = round.starts
    }
    if (!enrolled(member, round.round_no)) continue
    const result = advance(state, round, round.attended, round.presented)
    state = result.state
    if (result.warned) warningRounds.push(round.round_no)
  }
  const nextRound = (rounds.at(-1)?.round_no ?? 0) + 1
  return {
    attendances, presentations, warnings: state.warnings, warningRounds,
    daysSincePresentation: last === null ? null : localDate(last, zone).until(localDate(now, zone)).days,
    preview: enrolled(member, nextRound) && advance(state, current, true, false).warned,
  }
}
