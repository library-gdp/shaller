import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronRight, KeyRound, UserMinus } from 'lucide-react'
import type { Member, ScreenProps } from './types.ts'
import { allPages } from './rounds.ts'
import { useActivityData } from './ActivityData.tsx'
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

export default function Members(props: ScreenProps) {
  const { api, id, admin, study, me } = props
  const [selected, setSelected] = useState(id ?? me.id)
  const detail = useRef<HTMLElement>(null)
  const [confirm, setConfirm] = useState<'expel' | 'reissue'>()
  const [link, setLink] = useState('')
  const load = useCallback(async () => {
    const [active, stats] = await Promise.all([allPages<Active>(api, 'members'), allPages<Stats>(api, 'stats')])
    return { active: new Map(active.map(person => [person.id, person])), stats }
  }, [api])
  const { data, busy, failed, run, feedback, reload } = useActivityData(load)
  const person = data?.stats.find(p => p.member_id === selected)
  const target = data?.active.get(selected)
  useEffect(() => {
    if (id && person && id === selected) detail.current?.focus()
  }, [id, selected, person])
  function select(member: number) {
    setConfirm(undefined)
    setLink('')
    setSelected(member)
    requestAnimationFrame(() => detail.current?.focus())
  }
  return <div className="stack">
    <h1>구성원</h1>
    <div className="ac-status">{feedback}</div>
    {data && <div className="split">
      <section className="panel stack">
        <div className="row ac-between"><h2>현재 명단</h2><span className="ac-tag">{data.active.size}명</span></div>
        {data.stats.filter(p => p.status === 'active').map(p =>
          <button key={p.member_id} className="ac-person" disabled={busy}
            aria-current={p.member_id === selected ? 'true' : undefined} onClick={() => select(p.member_id)}>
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
            <button className="ac-result" key={p.member_id} disabled={busy} onClick={() => select(p.member_id)}>
              {p.nickname} · {p.status === 'left' ? '탈퇴' : '추방'} <ChevronRight size={16}/>
            </button>)}
        </details>}
      </section>
      <section className="panel stack" ref={detail} tabIndex={-1}>
        {!person ? <p>구성원을 찾을 수 없어요.</p> : <>
          <h2>{person.nickname}님의 활동</h2>
          <Summary person={person}/>
          {person.preview && <p>다음 출석 때 발표하지 않으면 경고가 추가됩니다.</p>}
          {target?.rests?.map((rest, index) =>
            <small key={index}>휴식 · {rest.first_day} ~ {rest.last_day}</small>)}
          {admin && target && person.status === 'active' && <div className="stack ac-entry">
            {link ? <>
              <p>{person.nickname}님의 계정으로 접속할 수 있는 링크예요. 본인에게만 전달해 주세요.</p>
              <PersonalLink api={api} link={link}/>
              <button disabled={busy} onClick={() => { setLink(''); void reload() }}>닫기</button>
            </> : confirm ? <>
              <strong>{person.nickname}님{confirm === 'expel' ? '을 추방' : '의 개인 링크를 재발급'}할까요?</strong>
              <p>{confirm === 'expel' ? '기존 활동 기록은 유지됩니다.' : target.id === me.id
                ? '이 기기에서도 로그아웃됩니다. 새 링크를 꼭 보관하세요.' : '별도 연락으로 본인을 확인해 주세요.'}
                {' '}기존 링크와 모든 기기 접속이 해제됩니다.</p>
              <div className="ac-choice">
                <button disabled={busy} onClick={() => setConfirm(undefined)}>취소</button>
                <button className="danger" disabled={busy || failed} onClick={() => run(async () => {
                  setConfirm(undefined)
                  if (confirm === 'reissue' && target.id === me.id) return props.onSelfReissue(target.version)
                  const result = await api.send<{personal_link: string}>('POST',
                    'members/' + target.id + '/' + confirm, {}, target.version)
                  if (confirm === 'expel') return load()
                  setLink(result.personal_link)
                })}>{confirm === 'expel' ? '추방 확정' : '재발급 확정'}</button>
              </div>
            </> : <div className="row">
              <button disabled={busy || failed} onClick={() => setConfirm('reissue')}><KeyRound size={16}/> 개인 링크 재발급</button>
              {target.id !== study.admin_id && <button disabled={busy || failed} className="danger"
                onClick={() => setConfirm('expel')}><UserMinus size={16}/> 추방</button>}
            </div>}
          </div>}
          <h3>출석과 발표 이력</h3>
          <TalkList key={selected} {...props} path={'members/' + selected + '/history'} history/>
        </>}
      </section>
    </div>}
  </div>
}

// 본인 링크 재발급 직후에는 기존 세션이 만료되어 복사 실패 시 서버를 재조회하면 링크를 잃는다.
export function PersonalLink({ api, link }: { api: ScreenProps['api']; link: string }) {
  const [status, setStatus] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle')
  async function copy() {
    setStatus('copying')
    try {
      await api.copy(link)
      setStatus('copied')
    } catch {
      setStatus('failed')
    }
  }
  return <>
    <input readOnly aria-label="새 개인 링크" value={link} onFocus={event => event.target.select()}/>
    <button disabled={status === 'copying'} onClick={copy}>{status === 'copied' ? '복사 완료' : '개인 링크 복사'}</button>
    {status === 'failed' && <p role="alert">자동 복사에 실패했어요. 위 링크를 선택해 직접 복사해 주세요.</p>}
  </>
}
