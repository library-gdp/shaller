import { useCallback, useEffect, useState } from 'react'
import { ArrowRight, CalendarClock, Check, ChevronRight, Clock3, UsersRound, X } from 'lucide-react'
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
  const { api, id, study, page, go } = props
  const load = useCallback(() => api.get<Detail>('meetings/' + (id ?? 'current')), [api, id])
  const { data: round, busy, failed, feedback, run, reload } = useActivityData(load)
  useEffect(() => {
    if (!round || round.closed_at !== null || busy || failed) return
    const next = [round.decision === 'pending' ? round.deadline : 0, round.starts]
      .map(seconds => seconds * 1000 - Date.now()).filter(delay => delay > 0)
    if (!next.length) return
    const timer = window.setTimeout(() => void reload(), Math.min(...next, 2147483000) + 200)
    return () => window.clearTimeout(timer)
  }, [round, busy, failed, reload])

  const current = page === 'current'
  const open = round?.closed_at === null
  const shared = round && { ...props, round, run }
  return <div className="stack">
    <div className="row ac-between">
      <h1>{current ? study.name : (round ? round.round_no + '회차 상세' : '회차 상세')}</h1>
      {!current && <button onClick={() => go('current')}>현재 회차 <ChevronRight size={16}/></button>}
    </div>
    <div className="ac-status">{feedback}</div>
    {shared && <fieldset key={round.id} className="ac-group split" disabled={busy || failed}>
      <div className="stack">
        <Schedule {...shared}/>
        {open && <Response {...shared}/>}
        {open && props.admin && <Decision {...shared}/>}
        {!current && <Records {...shared}/>}
      </div>
      <div className="stack">
        <Talks {...shared}/>
        {current && <button className="primary ac-wide" onClick={() => go('meeting', round.id)}>
          회차 상세 · 체크인과 발표 기록 <ArrowRight size={18}/>
        </button>}
      </div>
    </fieldset>}
  </div>
}

const decisionText = {
  pending: '응답 접수 중', required: '인원 미달 · 결정 필요',
  sufficient: '최소 인원 충족', proceed: '정상 진행 확정',
}

function Schedule({ round, study: { zone } }: RoundProps) {
  const start = local(round.starts, zone)
  const end = local(round.ends, zone)
  const until = local(round.deadline, zone)
  const closed = round.closed_at !== null
  const time = (date: typeof start) => date.toPlainTime().toString({ smallestUnit: 'minute' })
  return <section className="panel stack ac-hero">
    <div className="row ac-between">
      <strong className="ac-tag">{round.round_no}회차</strong>
      <strong>{closed ? '종료' : decisionText[round.decision]}</strong>
    </div>
    <div>
      <h2>{displayDate(round.starts, zone)}</h2>
      <div className="row"><Clock3 size={17}/> {time(start)} – {!end.toPlainDate().equals(start.toPlainDate())
        && displayDate(round.ends, zone) + ' '}{time(end)} <small>{zone}</small></div>
    </div>
    {!closed && <div className="stack ac-meter">
      <div className="row ac-between">
        <span className="row"><UsersRound size={18}/> 참석 예정 <b>{round.current_count}명</b></span>
        <span>최소 {round.minimum}명</span>
      </div>
      <progress value={Math.min(round.current_count, round.minimum)} max={round.minimum} aria-label="최소 인원 충족도"/>
      <small>응답 마감 · {displayDate(round.deadline, zone)} {time(until)}
        {round.deadline_count !== null && ' · 마감 당시 ' + round.deadline_count + '명'}</small>
    </div>}
  </section>
}

function Response({ round, api, me, run }: RoundProps) {
  const mine = round.participants.find(p => p.member_id === me.id)?.response
  function respond(response: 'yes' | 'no') {
    void run(() => api.send<Detail>('PUT', 'meetings/' + round.id + '/response', { response }, round.version))
  }
  return <section className="panel stack">
    <div className="row ac-between"><h2>내 응답</h2><span className="ac-tag">
      {mine === 'yes' ? '참석 예정' : mine === 'no' ? '불참 예정' : '미응답'}
    </span></div>
    <div className="ac-choice">
      <button aria-pressed={mine === 'yes'} onClick={() => respond('yes')}><Check size={18}/> 참석 예정</button>
      <button aria-pressed={mine === 'no'} onClick={() => respond('no')}><X size={18}/> 불참 예정</button>
    </div>
    <small className="muted">마감 후에도 회차가 끝날 때까지 응답을 바꿀 수 있어요.</small>
  </section>
}

function Decision({ round, api, study: { zone }, run }: RoundProps) {
  const required = round.decision === 'required'
  const [draft, setDraft] = useState<{ start: string; end: string }>()
  const [error, setError] = useState(false)
  const decide = (body: { kind: string }) => run(async () => {
    const result = await api.send<Detail>('POST', 'meetings/' + round.id + '/decision', body, round.version)
    if (body.kind === 'change' || body.kind === 'carry') {
      setDraft(undefined)
      setError(false)
    }
    return result
  })
  return <details className="panel" open={required || !!draft || undefined}>
    <summary><CalendarClock size={18}/> {required ? '운영자 결정 필요' : '일정 조정'}</summary>
    <div className="stack">
      {required && <>
        <p>마감 당시 인원이 부족했습니다. 종료하기 전에 진행 방법을 선택해 주세요.</p>
        <button className="primary" onClick={() => decide({ kind: 'proceed' })}>정상 진행</button>
      </>}
      <button aria-expanded={!!draft} onClick={() => {
        setError(false)
        setDraft(draft ? undefined : { start: localInput(round.starts, zone), end: localInput(round.ends, zone) })
      }}>날짜와 시간 변경</button>
      {draft && <form className="stack" onSubmit={event => {
        event.preventDefault()
        const fields = new FormData(event.currentTarget)
        try {
          const body = scheduleChange(String(fields.get('start')), String(fields.get('end')), zone)
          setError(false)
          void decide(body)
        } catch { setError(true) }
      }}>
        <small>{zone} 기준 · 기존 응답 유지</small>
        <label>시작<input type="datetime-local" name="start" defaultValue={draft.start} required/></label>
        <label>종료<input type="datetime-local" name="end" defaultValue={draft.end} required/></label>
        {error && <small role="alert">시작과 종료 순서, 서머타임 전환 시각을 확인해 주세요.</small>}
        <button className="primary">새 일정 저장</button>
      </form>}
      <button onClick={() => decide({ kind: 'carry' })}>다음 정기일로 이월 · 응답 초기화</button>
      <small className="muted">일정을 바꾸거나 이월해도 발표 신청과 자료는 유지됩니다.</small>
    </div>
  </details>
}
