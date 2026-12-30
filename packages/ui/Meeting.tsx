import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, CalendarClock, Check, ChevronDown, Clock3, UsersRound, X } from 'lucide-react'
import type { ScreenProps } from './types.ts'
import { displayDate, local, localInput, scheduleChange, type Detail } from './rounds.ts'
import { useActivityData } from './ActivityData.tsx'
import Talks from './Talks.tsx'
import Records from './Records.tsx'

export type RoundProps = ScreenProps & {
  round: Detail
  run: (action: () => Promise<Detail | void>, notice?: string) => Promise<void>
}

export default function Meeting(props: ScreenProps) {
  const { api, id, page, go, back } = props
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
  const open = round?.closed_at === null
  const shared = round && { ...props, round, run }
  return <div className="stack">
    {!current && <div className="row ac-between">
      <h1>{round ? round.round_no + '회차 상세' : '회차 상세'}</h1>
      {back && <button className="back-link" aria-label={back.label + ' 돌아가기'} onClick={back.returnToList}>
        <ArrowLeft size={17}/>{back.label}
      </button>}
    </div>}
    <div className="ac-status">{feedback}</div>
    {shared && <fieldset key={round.id} className="ac-group split" disabled={busy || failed}>
      <div className="stack">
        <Schedule {...shared}/>
        {!current && <Records {...shared}/>}
        {open && <Response {...shared}/>}
        {current && <button className="primary ac-wide" onClick={() => go('meeting', round.id)}>
          회차 상세 · 체크인과 발표 기록 <ArrowRight size={18}/>
        </button>}
        {open && props.admin && <Adjustment {...shared}/>}
      </div>
      <Talks {...shared}/>
    </fieldset>}
  </div>
}

function Schedule({ round, study: { zone } }: RoundProps) {
  const start = local(round.starts, zone).toPlainTime().toString({ smallestUnit: 'minute' })
  const closed = round.closed_at !== null
  return <section className="panel stack ac-hero">
    <div className="row ac-between">
      <strong className="ac-tag">{round.round_no}회차</strong>
      <strong className="ac-phase">{closed ? '종료' : '응답 접수 중'}</strong>
    </div>
    <div>
      <h2>{displayDate(round.starts, zone)}</h2>
      <div className="row"><Clock3 size={17}/> {start} <small>{zone}</small></div>
    </div>
    {!closed && <span className="row ac-attendance"><UsersRound size={18}/> 참석 예정 <b>{round.current_count}명</b></span>}
  </section>
}

function Response({ round, api, me, run }: RoundProps) {
  const mine = round.participants.find(p => p.member_id === me.id)?.response
  function respond(response: 'yes' | 'no') {
    void run(() => api.send<Detail>('PUT', 'meetings/' + round.id + '/response', { response }, round.version))
  }
  return <section className="panel stack ac-response">
    <div className="row ac-between"><h2>내 응답</h2><span className="ac-tag" aria-live="polite">
      {mine === 'yes' ? '참석 예정' : mine === 'no' ? '불참 예정' : '미응답'}
    </span></div>
    <div className="ac-choice">
      <button aria-pressed={mine === 'yes'} onClick={() => respond('yes')}><Check size={18}/> 참석 예정</button>
      <button aria-pressed={mine === 'no'} onClick={() => respond('no')}><X size={18}/> 불참 예정</button>
    </div>
    <small>회차가 끝날 때까지 응답을 바꿀 수 있어요.</small>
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
