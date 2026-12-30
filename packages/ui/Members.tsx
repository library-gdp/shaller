import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, KeyRound, Link2, RefreshCw, UserMinus } from 'lucide-react'
import type { Member, ScreenProps } from './types.ts'
import { allPages } from './rounds.ts'
import { useActivityData } from './ActivityData.tsx'
import { LinkCopy, useDetailView } from './Common.tsx'
import { TalkList } from './History.tsx'

type Active = Member & { resting: boolean; rests?: { first_day: string; last_day: string }[] }
type Stats = {
  member_id: number
  nickname: string
  status: Member['status']
  attendances: number
  presentations: number
  days_since_presentation: number | null
  warnings: number
  preview: boolean
}

function Summary({ person }: { person: Stats }) {
  const days = person.days_since_presentation
  return <>
    <span>출석 {person.attendances}회 · 발표 {person.presentations}회 · 경고 {person.warnings}회</span>
    <small className="muted">{days === null ? '발표 없음' : days === 0 ? '오늘 발표' :
      days < 0 ? '마지막 발표일 ' + (-days) + '일 후' : '마지막 발표 ' + days + '일 전'}</small>
  </>
}

type Invitation = { invite_link: string | null; version: number }

function Invite({ api, refresh }: ScreenProps) {
  const load = useCallback(() => api.get<Invitation>('study/invite'), [api])
  const { data, busy, failed, run, feedback } = useActivityData(load)
  function issue(rotate: boolean) {
    if (!data || (rotate && !confirm('기존 초대 링크는 즉시 무효화됩니다. 재발급할까요?'))) return
    void run(async () => {
      try {
        return await api.send<Invitation>('POST', rotate ? 'study/invite/rotate' : 'study/invite', {}, data.version)
      } finally { refresh() }
    })
  }
  return <section className="panel stack list-action ac-invite">
    <h2>구성원 초대</h2>
    {feedback}
    {data && !busy && !failed && (data.invite_link ? <>
      <small>같은 링크로 여러 명을 초대할 수 있어요. 함께할 사람에게만 보내세요.</small>
      <LinkCopy key={data.version} api={api} link={data.invite_link}/>
      <details>
        <summary>초대 링크 관리</summary>
        <small>재발급하면 보냈던 링크로는 더 이상 참여할 수 없어요.</small>
        <button className="danger" onClick={() => issue(true)}>초대 링크 재발급</button>
      </details>
    </> : <>
      <p>초대 링크를 만들어 함께할 사람에게 보내세요.</p>
      <button className="primary" onClick={() => issue(false)}><Link2 size={17}/> 초대 링크 생성</button>
    </>)}
  </section>
}

export default function Members(props: ScreenProps) {
  const { api, id, admin, study, me } = props
  const [selected, setSelected] = useState(id ?? me.id)
  const view = useDetailView(!!id)
  const pendingTarget = useRef(id)
  const [confirm, setConfirm] = useState<'expel' | 'recovery'>()
  const [link, setLink] = useState('')
  const load = useCallback(async () => {
    const [active, stats] = await Promise.all([allPages<Active>(api, 'members'), allPages<Stats>(api, 'stats')])
    return { active: new Map(active.map(person => [person.id, person])), stats }
  }, [api])
  const { data, busy, failed, run, feedback, reload } = useActivityData(load)
  const person = data?.stats.find(p => p.member_id === selected)
  const target = data?.active.get(selected)
  useEffect(() => {
    if (pendingTarget.current && data) {
      pendingTarget.current = undefined
      view.show()
    }
  }, [data])
  function select(member: number, button: HTMLButtonElement) {
    setConfirm(undefined)
    setLink('')
    setSelected(member)
    view.show(button)
  }
  return <div className="stack browse" data-detail={view.open}>
    <h1>구성원</h1>
    {admin && <Invite {...props}/>}
    <div className="ac-status">{feedback}</div>
    {data && <div className="split panes">
      <section className="panel stack">
        <div className="row ac-between">
          <h2>현재 명단 <span className="ac-tag" aria-live="polite">{data.active.size}명</span></h2>
          <button className="back-link" aria-label="명단 새로고침" disabled={busy} onClick={() => reload()}>
            <RefreshCw size={16}/> 새로고침
          </button>
        </div>
        {data.stats.filter(p => p.status === 'active').map(p =>
          <button key={p.member_id} className="ac-person" disabled={busy}
            aria-current={p.member_id === selected ? 'true' : undefined}
            onClick={event => select(p.member_id, event.currentTarget)}>
            <span className="row">
              <b>{p.nickname}</b>
              {p.member_id === study.admin_id && <small className="ac-tag">운영자</small>}
              {p.member_id === me.id && <small>나</small>}
              {data.active.get(p.member_id)?.resting && <small className="ac-tag">휴식 중</small>}
            </span>
            <Summary person={p}/>
          </button>)}
        {data.stats.some(p => p.status !== 'active') && <details>
          <summary>이전 구성원 기록</summary>
          {data.stats.filter(p => p.status !== 'active').map(p =>
            <button className="ac-result" key={p.member_id} disabled={busy}
              onClick={event => select(p.member_id, event.currentTarget)}>
              {p.nickname} · {p.status === 'left' ? '탈퇴' : '추방'} <ChevronRight size={16}/>
            </button>)}
        </details>}
      </section>
      <div className="panel stack detail-pane" ref={view.detail} tabIndex={-1}
        role="region" aria-label={person ? person.nickname + '님의 활동' : '구성원 상세'}>
        <button className="back-link list-return" onClick={view.close}><ArrowLeft size={17}/>구성원 목록</button>
        {!person ? <p>구성원을 찾을 수 없어요.</p> : <>
          <h2>{person.nickname}님의 활동</h2>
          <Summary person={person}/>
          {person.preview && <p>다음 출석 때 발표하지 않으면 경고가 추가됩니다.</p>}
          {target?.rests?.map((rest, index) =>
            <small key={index}>휴식 · {rest.first_day} ~ {rest.last_day}</small>)}
          {admin && target && target.id !== study.admin_id && person.status === 'active' && <div className="stack ac-entry">
            {link ? <>
              <p>{person.nickname}님에게만 직접 전달하세요. 발급 후 30분 동안 한 번만 사용할 수 있어요.</p>
              <LinkCopy api={api} link={link} recovery/>
              <button disabled={busy} onClick={() => { setLink(''); void reload() }}>닫기</button>
            </> : confirm ? <>
              <strong>{person.nickname}님{confirm === 'expel' ? '을 추방' : '의 계정 복구 링크를 발급'}할까요?</strong>
              <p>{confirm === 'expel' ? '모든 기기에서 로그아웃되며 기존 활동 기록은 유지됩니다.'
                : '이전에 발급한 복구 링크는 즉시 무효화됩니다.'}</p>
              <div className="ac-choice">
                <button disabled={busy} onClick={() => setConfirm(undefined)}>취소</button>
                <button className="danger" disabled={busy || failed} onClick={() => run(async () => {
                  setConfirm(undefined)
                  const result = await api.send<{recovery_link: string}>('POST',
                    'members/' + target.id + '/' + confirm, {}, target.version)
                  if (confirm === 'expel') return load()
                  setLink(result.recovery_link)
                })}>{confirm === 'expel' ? '추방 확정' : '발급 확정'}</button>
              </div>
            </> : <div className="row">
              <button disabled={busy || failed} onClick={() => setConfirm('recovery')}><KeyRound size={16}/> 계정 복구 링크 발급</button>
              <button disabled={busy || failed} className="danger"
                onClick={() => setConfirm('expel')}><UserMinus size={16}/> 추방</button>
            </div>}
          </div>}
          <h3>출석과 발표 이력</h3>
          <TalkList key={selected} {...props} path={'members/' + selected + '/history'}/>
        </>}
      </div>
    </div>}
  </div>
}
