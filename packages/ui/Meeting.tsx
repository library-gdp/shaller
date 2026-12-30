import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, CalendarClock, Check, ChevronDown, Clock3, RefreshCw, UserPlus, UsersRound, X } from 'lucide-react'
import type { ScreenProps } from './types.ts'
import { displayDate, local, localInput, meetingPhase, responseGroups, scheduleChange, type Detail } from './rounds.ts'
import { useActivityData } from './ActivityData.tsx'
import Talks from './Talks.tsx'
import Records, { MyRecords } from './Records.tsx'

export type RoundProps = ScreenProps & {
  round: Detail
  phase: ReturnType<typeof meetingPhase>
  reloadRound: () => void
  run: (action: () => Promise<Detail | void>, notice?: string) => Promise<void>
}

export default function Meeting(props: ScreenProps) {
  const { api, id, page, back, target } = props
  const load = useCallback(() => api.get<Detail>('meetings/' + (id ?? 'current')), [api, id])
  const { data: round, busy, failed, feedback, run, reload } = useActivityData(load)
  useEffect(() => {
    if (!round || round.closed_at !== null || busy || failed) return
    const delay = round.starts * 1000 - Date.now()
    if (delay <= 0) return
    const timer = window.setTimeout(() => void reload(), Math.min(delay, 2147483000) + 200)
    return () => window.clearTimeout(timer)
  }, [round, busy, failed, reload])

  const current = page === 'current'
  const roster = target === 'records'
  const shared: RoundProps | undefined = round && {
    ...props, round, run, reloadRound: () => void reload(), phase: meetingPhase(round, Date.now()),
  }
  const open = round?.closed_at === null
  const responseFirst = !roster && (shared?.phase === 'upcoming' || target === 'response')
  const group = useRef<HTMLFieldSetElement>(null)
  const arrived = useRef(false)
  useEffect(() => {
    // Jump once, after loading. Edits and retries should keep the user's place.
    if (!target || target === 'records' || !round || busy || failed || arrived.current) return
    arrived.current = true
    const selector = typeof target === 'object' ? '[data-speaker="' + target.speaker + '"]' :
      target === 'response' ? '.ac-response' : '.ac-talks'
    const section = group.current?.querySelector<HTMLElement>(selector)
    section?.focus({ preventScroll: true })
    section?.scrollIntoView({ block: target === 'response' ? 'nearest' : 'start' })
  }, [target, round, busy, failed])

  return <div className="stack">
    <div className="ac-status">
      {!current && <div className="row ac-between ac-detail-bar">
        <h1>{round && round.round_no}회차 {roster ? '출석부' : '상세'}</h1>
        {back && <button className="back-link" aria-label={back.label + ' 돌아가기'} onClick={back.returnToList}>
          <ArrowLeft size={17}/>{back.label}
        </button>}
      </div>}
      {feedback}
    </div>
    {shared && <fieldset key={shared.round.id} ref={group} className="ac-group stack" disabled={busy || failed}>
      <Schedule {...shared}/>
      <div className="split">
        <div className="stack">
          {open && <div className="panel stack ac-personal">
            {responseFirst && <Response {...shared}/>}
            <MyRecords {...shared}/>
            {!responseFirst && !roster && <Response {...shared}/>}
          </div>}
          {!current && <Records {...shared}/>}
          {open && props.admin && !roster && <Adjustment {...shared}/>}
        </div>
        <Talks {...shared}/>
      </div>
    </fieldset>}
  </div>
}

function Schedule({ round, phase, study: { zone }, page, admin, me, go, target, reloadRound }: RoundProps) {
  const start = local(round.starts, zone).toPlainTime().toString({ smallestUnit: 'minute' })
  const date = displayDate(round.starts, zone)
  const status = { closed: '종료', upcoming: '시작 전', started: '진행 중' }[phase]
  if (target === 'records' || phase === 'closed') return <div className="row ac-summary">
    <strong className="ac-tag">{status}</strong>
    <strong>{date} {start}</strong>
    <small>{zone}</small>
  </div>
  const groups = responseGroups(round.participants)
  const firstInvite = page === 'current' && admin && round.round_no === 1 &&
    !round.participants.some(p => p.enrolled && p.member_id !== me.id)
  return <section className="panel ac-hero">
    <div className="ac-date">
      <div className="row">
        <strong className="ac-tag">{round.round_no}회차</strong>
        <strong className="ac-phase">{status}</strong>
      </div>
      <h2>{date}</h2>
      <div className="row"><Clock3 size={17}/> {start} <small>{zone}</small></div>
    </div>
    {firstInvite ? <div className="ac-first-invite row ac-between">
      <span className="row"><UsersRound size={18}/> 참석 예정 {round.current_count}명</span>
      <button onClick={() => go('members')}><UserPlus size={18}/> 구성원 초대하기</button>
    </div> : <details className="ac-attendance">
      <summary>
        {groups.map(({ label, people }) => <span key={label}>{label}<b>{people.length}명</b></span>)}
        <ChevronDown size={18}/>
      </summary>
      <div className="ac-names">
        {groups.map(({ label, people }) => people.length > 0 && <p key={label}>
          <strong>{label}</strong> {people.map(p => p.nickname).join(', ')}
        </p>)}
        <button onClick={reloadRound}><RefreshCw size={16}/> 참석 응답 새로고침</button>
      </div>
    </details>}
  </section>
}

function Response({ round, api, me, run, phase, target }: RoundProps) {
  const mine = round.participants.find(p => p.member_id === me.id)
  const response = mine?.response
  function respond(value: 'yes' | 'no') {
    if (response === value) return
    void run(() => api.send<Detail>('PUT', 'meetings/' + round.id + '/response', { response: value }, round.version))
  }
  const choices = <>
    <div className="ac-choice">
      <button aria-pressed={response === 'yes'} onClick={() => respond('yes')}><Check size={18}/> 참석 예정</button>
      <button aria-pressed={response === 'no'} onClick={() => respond('no')}><X size={18}/> 불참 예정</button>
    </div>
    <small aria-live="polite">{response === 'yes' && !mine?.attended ? '참석 예정이에요. 모임에 오면 체크인해 주세요.' :
      response === 'no' ? '불참 예정이에요. 회차 종료 전까지 바꿀 수 있어요.' :
        '회차가 끝날 때까지 응답을 바꿀 수 있어요.'}</small>
  </>
  if (phase === 'started' && target !== 'response') return <details className="ac-previous">
    <summary>내 참석 응답
      <span aria-live="polite">{response === 'yes' ? '참석 예정' : response === 'no' ? '불참 예정' : '미응답'}</span>
      <ChevronDown size={16}/>
    </summary>
    <div className="stack ac-response">{choices}</div>
  </details>
  return <section className="stack ac-response" tabIndex={-1} aria-label="내 참석 응답">
    <div className="row ac-between">
      <h2>{response || phase === 'started' ? '내 참석 응답' : '참석하실 건가요?'}</h2>
      <span className="ac-tag" aria-live="polite">{response ? '응답 완료' : '미응답'}</span>
    </div>
    {choices}
  </section>
}

function Adjustment({ round, api, study: { zone }, run }: RoundProps) {
  const [draft, setDraft] = useState('')
  const [error, setError] = useState(false)
  const save = (body: { kind: string }) => run(async () => {
    const result = await api.send<Detail>('POST', 'meetings/' + round.id + '/schedule', body, round.version)
    setDraft('')
    setError(false)
    return result
  }, body.kind === 'carry' ? '일정을 이월하고 참석 응답을 초기화했어요.' : '새 일정을 저장했어요.')
  return <details className="panel ac-adjust">
    <summary><CalendarClock size={18}/> 일정 조정 <ChevronDown size={18}/></summary>
    <div className="stack">
      <button aria-expanded={!!draft} onClick={() => {
        setError(false)
        setDraft(draft ? '' : localInput(round.starts, zone))
      }}>날짜와 시간 변경</button>
      {draft && <form className="stack" onSubmit={event => {
        event.preventDefault()
        const fields = new FormData(event.currentTarget)
        try {
          const body = scheduleChange(String(fields.get('start')), zone)
          setError(false)
          void save(body)
        } catch { setError(true) }
      }}>
        <small>{zone} 기준 · 기존 응답 유지</small>
        <label>시작<input type="datetime-local" name="start" defaultValue={draft} required/></label>
        {error && <small role="alert">시작 시각과 서머타임 전환 시각을 확인해 주세요.</small>}
        <button className="primary">새 일정 저장</button>
      </form>}
      <button className="danger" onClick={() => {
        if (window.confirm(round.round_no + '회차를 다음 정기일로 이월할까요?\n모든 구성원의 참석·불참 응답이 초기화됩니다. 발표 신청과 자료는 유지됩니다.')) {
          void save({ kind: 'carry' })
        }
      }}>다음 정기일로 이월 · 응답 초기화</button>
      <small className="muted">일정을 바꾸거나 이월해도 발표 신청과 자료는 유지됩니다.</small>
    </div>
  </details>
}
