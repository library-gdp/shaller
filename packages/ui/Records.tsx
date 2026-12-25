import { useState } from 'react'
import { BadgeCheck, Mic2 } from 'lucide-react'
import type { RoundProps } from './Meeting.tsx'
import type { Detail, RecordFlags } from './rounds.ts'

export default function Records({ round, api, admin, me, go, run }: RoundProps) {
  const [editing, setEditing] = useState(false)
  const [confirm, setConfirm] = useState<number>()
  const open = round.closed_at === null
  const own = round.participants.find(p => p.member_id === me.id)
  const attendees = round.participants.filter(p => p.attended)
  const speakers = round.participants.filter(p => p.presented)
  const editable = admin && (open || editing)
  const path = 'meetings/' + round.id
  const record = (member: number, body: Partial<RecordFlags>) =>
    run(() => api.send<Detail>('PUT', path + '/records/' + member, body, round.version),
      open ? '' : '정정한 기록으로 통계와 경고를 다시 계산했습니다.')
  return <section className="panel stack">
    <div className="row ac-between"><h2>활동 기록</h2>
      <small>출석 {attendees.length}명 · 발표 {speakers.length}명</small>
    </div>
    {open && own && <div className="ac-choice">
      <button aria-pressed={own.attended} onClick={() => record(me.id, { attended: !own.attended })}>
        <BadgeCheck size={17}/> {own.attended ? '체크인 취소' : '체크인'}
      </button>
      <button aria-pressed={own.presented} onClick={() => record(me.id, { presented: !own.presented })}>
        <Mic2 size={17}/> {own.presented ? '발표 완료 취소' : '발표 완료'}
      </button>
    </div>}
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
    {open && admin && (round.decision === 'required'
      ? <p>인원 미달에 대한 결정을 먼저 내려 주세요.</p>
      : confirm !== round.version
        ? <button onClick={() => setConfirm(round.version)}>회차 종료</button>
        : <div className="ac-entry stack">
          <strong>{round.round_no}회차를 종료할까요?</strong>
          <p>출석 {attendees.length}명 · {attendees.map(p => p.nickname).join(', ') || '없음'}</p>
          <p>발표 {speakers.length}명 · {speakers.map(p => p.nickname).join(', ') || '없음'}</p>
          <small>기록과 경고를 확정하고 다음 회차를 만듭니다.</small>
          <div className="ac-choice">
            <button onClick={() => setConfirm(undefined)}>취소</button>
            <button className="primary" onClick={() => run(async () => {
              await api.send('POST', path + '/close', {}, round.version)
              go('current')
            })}>종료 확정</button>
          </div>
        </div>)}
  </section>
}
