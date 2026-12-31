import { useEffect, useRef, useState } from 'react'
import { BadgeCheck, ChevronRight, ClipboardList, Mic2, RefreshCw } from 'lucide-react'
import { listPosition } from './Common.tsx'
import type { RoundProps } from './Meeting.tsx'
import type { Detail, RecordFlags } from './rounds.ts'

export function MyRecords({ round, phase, api, admin, me, page, go, run }: RoundProps) {
  const own = round.participants.find(p => p.member_id === me.id)
  if (!own?.enrolled) return null
  const openRoster = (button: HTMLButtonElement) => go('meeting', round.id, listPosition(button), 'records')
  if (page === 'current' && phase === 'upcoming' && !own.attended && !own.presented) {
    return <button className="ac-roster-link" onClick={event => openRoster(event.currentTarget)}>
      <ClipboardList size={18}/> {admin ? '출석부 관리' : '출석부 보기'}
      <small>체크인 · 발표 기록</small><ChevronRight size={16}/>
    </button>
  }
  const record = (body: Partial<RecordFlags>) =>
    run(() => api.send<Detail>('PUT', 'meetings/' + round.id + '/records/' + me.id, body, round.version))
  return <section className="stack ac-mine">
    <div className="row ac-between">
      <h2>내 출석과 발표</h2>
      {page === 'current' && <button className="back-link" onClick={event => openRoster(event.currentTarget)}>
        {admin ? '출석부 · 회차 종료' : '출석부 보기'}<ChevronRight size={16}/>
      </button>}
    </div>
    <div className="ac-choice">
      <button className={phase === 'started' && !own.attended ? 'primary' : ''}
        aria-pressed={own.attended} onClick={() => record({ attended: !own.attended })}>
        <BadgeCheck size={18}/> {own.attended ? '체크인 취소' : '체크인'}
      </button>
      <button className={phase === 'started' && own.signed_up && own.attended && !own.presented ? 'primary' : ''}
        aria-pressed={own.presented} onClick={() => record({ presented: !own.presented })}>
        <Mic2 size={18}/> {own.presented ? '발표 완료 취소' : '발표 완료'}
      </button>
    </div>
    <small aria-live="polite">{own.attended || own.presented
      ? [own.attended ? '출석 완료' : '출석 미기록', own.presented ? '발표 완료' : own.signed_up && '발표 미기록'].filter(Boolean).join(' · ')
      : '실제로 참석하거나 발표한 뒤 각각 기록해 주세요.'}</small>
  </section>
}

export default function Records({ round, api, admin, go, run, onClosed, phase, reloadRound }: RoundProps) {
  const [editing, setEditing] = useState(false)
  const [confirm, setConfirm] = useState<number>()
  const review = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (review.current) {
      review.current.focus({ preventScroll: true })
      review.current.scrollIntoView({ block: 'nearest' })
    }
  }, [confirm])
  const open = round.closed_at === null
  const attendees = round.participants.filter(p => p.attended)
  const speakers = round.participants.filter(p => p.presented)
  const missingAttendance = round.participants.filter(p => p.enrolled && p.response === 'yes' && !p.attended)
  const missingTalks = round.participants.filter(p => p.enrolled && p.signed_up && !p.presented)
  const editable = admin && (open || editing)
  const path = 'meetings/' + round.id
  const record = (member: number, body: Partial<RecordFlags>) =>
    run(() => api.send<Detail>('PUT', path + '/records/' + member, body, round.version),
      open ? '' : '정정한 기록으로 통계와 경고를 다시 계산했습니다.')
  return <section className="panel stack">
    <div className="row ac-between">
      <div>
        <h2>구성원별 기록</h2>
        <small aria-live="polite">출석 {attendees.length}명 · 발표 {speakers.length}명</small>
      </div>
      {open && <button className="back-link" aria-label="출석부 새로고침" onClick={reloadRound}>
        <RefreshCw size={16}/> 새로고침
      </button>}
    </div>
    {!open && admin && <button aria-pressed={editing} onClick={() => setEditing(!editing)}>
      {editing ? '정정 모드 종료' : '종료 기록 정정'}
    </button>}
    {editable && <small className="muted">운영자 · 체크하면 바로 저장됩니다.</small>}
    <table>
      <thead><tr><th>구성원</th><th>출석</th><th>발표</th></tr></thead>
      <tbody>{round.participants.map(person => <tr key={person.member_id}>
        <th scope="row"><button className="ac-link" onClick={() => go('members', person.member_id)}>
          {person.nickname}
        </button></th>
        {(['attended', 'presented'] as const).map(flag => <td key={flag}>
          {editable && person.enrolled ? <label className="ac-check"><input type="checkbox"
            aria-label={person.nickname + (flag === 'attended' ? ' 출석' : ' 발표')}
            checked={person[flag]} onChange={event => record(person.member_id, { [flag]: event.target.checked })}/>
          </label> : person[flag] ? '완료' : '–'}
        </td>)}
      </tr>)}</tbody>
    </table>
    {open && admin && onClosed && (confirm !== round.version
        ? <button onClick={() => setConfirm(round.version)}>회차 종료</button>
        : <div className="ac-entry stack ac-review" role="group" aria-label="회차 종료 확인" ref={review} tabIndex={-1}>
          <strong>{round.round_no}회차를 종료할까요?</strong>
          {phase === 'upcoming' && <p className="danger">예정된 시작 시각이 아직 지나지 않았어요.</p>}
          <p>출석 {attendees.length}명 · {attendees.map(p => p.nickname).join(', ') || '없음'}</p>
          <p>발표 {speakers.length}명 · {speakers.map(p => p.nickname).join(', ') || '없음'}</p>
          {!!missingAttendance.length && <small>참석 예정이지만 출석 기록 없음 · {missingAttendance.map(p => p.nickname).join(', ')}</small>}
          {!!missingTalks.length && <small>신청했지만 발표 기록 없음 · {missingTalks.map(p => p.nickname).join(', ')}</small>}
          <small>기록과 경고를 확정하고 다음 회차를 만듭니다.</small>
          <div className="ac-choice">
            <button onClick={() => setConfirm(undefined)}>취소</button>
            <button className="primary" onClick={() => run(async () => {
              await api.send('POST', path + '/close', {}, round.version)
              onClosed({ id: round.id, round_no: round.round_no })
            })}>종료 확정</button>
          </div>
        </div>)}
  </section>
}
