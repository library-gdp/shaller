import { useCallback, useEffect, useRef, useState } from 'react'
import { Temporal } from '@js-temporal/polyfill'
import { ChevronLeft, ChevronRight, Search } from 'lucide-react'
import type { ScreenProps } from './types.ts'
import { allPages, displayDate, local, monthRange, type Round, type Talk } from './rounds.ts'
import { useActivityData } from './ActivityData.tsx'
import { listPosition, useList } from './Common.tsx'
import type { Page } from '../contracts/common.ts'

export function TalkList({ api, path, study, go, query }: ScreenProps & { path: string; query?: string }) {
  const heading = useRef<HTMLHeadingElement>(null)
  const announced = useRef(false)
  const list = useList(useCallback(async (cursor: number) => {
    const page = await api.get<Page<Talk>>(path + (path.includes('?') ? '&' : '?') + 'cursor=' + cursor)
    return { ...page, items: page.items.map(item => ({ ...item, id: item.meeting_id + '/' + item.member_id })) }
  }, [api, path]))
  useEffect(() => {
    if (list.busy || announced.current || !heading.current) return
    // A failed initial page still needs focus on retry. Later pages and returns keep their place.
    announced.current = !list.failed
    heading.current.focus({ preventScroll: true })
    heading.current.scrollIntoView({ block: 'start' })
  }, [list.busy, list.failed])
  return <>
    {query && <h3 className="ac-search-heading" tabIndex={-1} ref={heading}>‘{query}’ 검색 결과</h3>}
    {list.empty && <p role="status" className="muted">{query ? '검색 결과가 없어요.' : '출석과 발표 이력이 없어요.'}</p>}
    {list.items.map(item => <button className="ac-result" key={item.id}
      onClick={event => go('meeting', item.meeting_id, listPosition(event.currentTarget),
        query ? { speaker: item.member_id } : undefined)}>
      <span>
        <small>{item.round_no}회차 · {item.closed_at === null ? '현재' : '종료'} · {displayDate(item.starts, study.zone)}</small>
        <strong>{!query
          ? [item.attended && '출석', item.presented && '발표'].filter(Boolean).join(' · ')
          : item.title || '무제'}</strong>
        {query ? item.nickname : (item.signed_up || item.presented) && (item.title || '무제')}
      </span><ChevronRight size={18}/>
    </button>)}
    {list.tail}
  </>
}

export default function History(props: ScreenProps) {
  const { study } = props
  const today = Temporal.Now.plainDateISO(study.zone)
  const [month, setMonth] = useState(today.toPlainYearMonth())
  const [{ query, sequence }, setSearch] = useState({ query: '', sequence: 0 })
  const [draft, setDraft] = useState('')
  const range = monthRange(month)
  function move(months: number) {
    setMonth(month.add({ months }))
  }
  return <div className="stack">
    <h1>기록</h1>
    <div className="split">
      <section className="panel stack ac-search">
        <h2>전체 발표 검색</h2>
        <form onSubmit={event => {
          event.preventDefault()
          setSearch({ query: draft.trim(), sequence: sequence + 1 })
        }}>
          <label>제목 또는 발표자<input type="search" maxLength={512} value={draft}
            onChange={event => { setDraft(event.target.value); if (!event.target.value.trim()) setSearch({ query: '', sequence }) }}/></label>
          <button className="primary" disabled={!draft.trim()}><Search size={17}/> 검색</button>
        </form>
        {query && <TalkList key={sequence} {...props} query={query} path={'talks?q=' + encodeURIComponent(query)}/>}
      </section>
      <section className="panel stack">
        <div className="row ac-between">
          <button aria-label="이전 달" onClick={() => move(-1)}><ChevronLeft size={18}/></button>
          <h2>{month.year}년 {month.month}월</h2>
          <button aria-label="다음 달" onClick={() => move(1)}><ChevronRight size={18}/></button>
        </div>
        <Month key={range.path} {...props} {...range} month={month} today={today}/>
      </section>
    </div>
  </div>
}

function Month({ month, today, path, offset, api, go, study }: ScreenProps & {
  month: Temporal.PlainYearMonth; today: Temporal.PlainDate; path: string; offset: number
}) {
  const { data, feedback, failed } = useActivityData(useCallback(() => allPages<Round>(api, path), [api, path]))
  return <>
    {feedback}
    {!failed && data && <>
      <div className="ac-calendar">
        {[...'일월화수목금토'].map(day => <small key={day}>{day}</small>)}
        {Array.from({ length: month.daysInMonth }, (_, i) => {
          const day = i + 1
          const rounds = data.filter(r => local(r.starts, study.zone).day === day)
          const style = { gridColumnStart: i ? undefined : offset + 1 }
          const current = today.equals(month.toPlainDate({ day })) ? 'date' : undefined
          return rounds.length ? <div key={day} style={style}>
            {rounds.map(r => <button key={r.id} aria-current={current}
              aria-label={day + '일 ' + r.round_no + '회차 ' + (r.closed_at === null ? '현재' : '종료')}
              className={r.closed_at === null ? 'primary' : ''}
              onClick={event => go('meeting', r.id, listPosition(event.currentTarget))}>
              {day}<small>{r.closed_at === null ? '현재' : '종료'}</small>
            </button>)}
          </div> : <span key={day} style={style} aria-current={current}>{day}</span>
        })}
      </div>
      {!data.length && <p className="muted">이달에 등록된 회차가 없어요.</p>}
      {data.map(r => <button className="ac-result" key={r.id}
        onClick={event => go('meeting', r.id, listPosition(event.currentTarget))}>
        <span><strong>{r.round_no}회차 · {r.closed_at === null ? '현재' : '종료'}</strong>
          {displayDate(r.starts, study.zone)}</span><ChevronRight size={18}/>
      </button>)}
    </>}
  </>
}
