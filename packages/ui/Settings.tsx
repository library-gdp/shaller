import { useState } from 'react';
import { Link2, Plus } from 'lucide-react';
import { newMeeting } from '../../apps/web/src/server/domain/meeting.ts';
import type { Api, Schedule, Study } from './types.ts';
import { date, LinkCopy, useAction } from './Common.tsx';

type Created = { study: Study; meeting: { starts: number; ends: number }; personal_link: string };
type Props = { study: Study; api: Api; refresh(): void; enter(url: string): void };

function time(minutes: number) {
  return [Math.floor(minutes / 60), minutes % 60].map(v => String(v).padStart(2, '0')).join(':');
}
function preview(schedule: Schedule, zone: string) {
  try { return newMeeting({ ...schedule, zone }, Math.floor(Date.now() / 1000)); }
  catch { return null; }
}
function range(meeting: Created['meeting'], zone: string) {
  return date(meeting.starts, zone) + ' – ' + date(meeting.ends, zone);
}

export default function Settings(props: Props) {
  const [creating, toggle] = useState(false);
  return <Editor {...props} key={String(creating)} creating={creating} toggle={() => toggle(!creating)}/>;
}

function Editor({ study, api, refresh, enter, creating, toggle }: Props & { creating: boolean; toggle(): void }) {
  const { weekday, start_min, end_min, minimum, lead_min, enabled, n, m } = study;
  const [form, set] = useState<Schedule>({
    name: creating ? '' : study.name, weekday, start_min, end_min, minimum, lead_min, enabled, n, m,
  });
  const [version, accept] = useState(study.version);
  const stale = !creating && study.version > version;
  const [zone, setZone] = useState(study.zone);
  const [nickname, setNickname] = useState('');
  const [invite, setInvite] = useState('');
  const [created, done] = useState<Created>();
  const [key] = useState(() => crypto.randomUUID());
  const action = useAction();
  const slot = preview(form, zone);
  const issue = form.start_min >= form.end_min ? '종료는 시작보다 늦어야 해요.' :
    form.m > form.n ? '최소 발표 수는 기준 출석 수보다 클 수 없어요.' :
    !slot ? '시간대와 일정, 인원, 마감 값을 확인하세요.' : '';
  if (created) return <section className="panel stack">
    <h1>{created.study.name}</h1>
    <p>첫 회차 · {range(created.meeting, created.study.zone)} ({created.study.zone})</p>
    <LinkCopy api={api} link={created.personal_link} personal/>
    <button className="primary" onClick={() => enter(created.personal_link)}>새 스터디 열기</button>
    <button onClick={toggle}>기존 스터디에 머무르기</button>
  </section>;

  function count(field: 'minimum' | 'lead_min' | 'n' | 'm', label: string) {
    return <label>{label}<input type="number" min={field === 'lead_min' ? 0 : 1} required
      value={Number.isNaN(form[field]) ? '' : form[field]}
      onChange={e => set({ ...form, [field]: e.target.valueAsNumber })}/></label>;
  }
  function clock(field: 'start_min' | 'end_min', label: string) {
    return <label>{label}<input type="time" required value={time(form[field] % 1440)} onChange={e => {
      const value = e.target.valueAsNumber / 60000;
      set({ ...form, [field]: field === 'end_min' && value === 0 ? 1440 : value });
    }}/></label>;
  }
  async function save() {
    if (creating) {
      done(await api.send<Created>('POST', 'studies', { ...form, zone, nickname, create_key: key }));
    } else {
      try { accept((await api.send<Study>('PUT', 'study', form, version)).version); }
      finally { refresh(); }
    }
  }
  function issueInvite() {
    if (!confirm('기존 초대 링크는 폐기됩니다. 새 초대 링크를 발급할까요?')) return;
    void action.run(async () => {
      try {
        const result = await api.send<{ invite_link: string; version: number }>('POST', 'study/invite', {}, version);
        accept(result.version);
        setInvite(result.invite_link);
      } finally { refresh(); }
    });
  }
  return <div className="stack">
    <div className="row">
      <h1>{creating ? '새 스터디 만들기' : '운영 설정'}</h1>
      <button disabled={action.busy} onClick={toggle}>{creating ? '취소' : <><Plus size={18}/>새 스터디 만들기</>}</button>
    </div>
    {stale && <section className="panel stack">
      <h2>다른 곳에서 설정을 변경했어요</h2>
      <p>최신 설정 · {study.name} · {'월화수목금토일'[study.weekday - 1]}요일 {time(start_min)}–{time(end_min)} ·
        최소 {minimum}명 · {lead_min}분 전 마감 · 발표 의무 {enabled ? '켜짐' : '꺼짐'} ({m}/{n})</p>
      <button type="button" onClick={() => { setInvite(''); accept(study.version); }}>확인 후 내 수정 계속하기</button>
    </section>}
    <form className="split" onSubmit={e => { e.preventDefault(); if (!stale) void action.run(save, '설정을 저장했어요.'); }}>
      <section className="panel stack">
        <h2>기본 일정</h2>
        <label>스터디명<input required maxLength={100} value={form.name} onChange={e => set({ ...form, name: e.target.value })}/></label>
        {creating ? <>
          <label>새 운영자 닉네임<input required maxLength={100} value={nickname} onChange={e => setNickname(e.target.value)}/></label>
          <label>시간대<input required maxLength={100} value={zone} placeholder="Asia/Seoul" onChange={e => setZone(e.target.value)}/></label>
        </> : <p className="muted">{zone} 기준 · 일정은 다음 신규 회차부터 적용됩니다.</p>}
        <label>정기 요일<select value={form.weekday} onChange={e => set({ ...form, weekday: +e.target.value })}>
          {[...'월화수목금토일'].map((d, i) => <option key={d} value={i + 1}>{d}요일</option>)}
        </select></label>
        <div className="fields">{clock('start_min', '시작')}{clock('end_min', '종료')}</div>
        <small>종료 시각 00:00은 다음 날 자정이에요.</small>
        <div className="fields">{count('minimum', '최소 인원')}{count('lead_min', '마감 (시작 몇 분 전)')}</div>
      </section>
      <div className="stack">
        <section className="panel stack">
          <label className="toggle">발표 의무<input type="checkbox" role="switch" checked={form.enabled}
            onChange={e => set({ ...form, enabled: e.target.checked })}/></label>
          <div className="fields">{count('n', '기준 출석 수 (N)')}{count('m', '최소 발표 수 (M)')}</div>
          <p className="muted">회차 종료 때 최근 N회 출석 중 발표가 M회 미만이면 경고가 추가돼요.
            의무를 켜거나 활성 규칙을 바꾸면 평가 구간과 경고가 초기화됩니다.</p>
          {issue ? <p role="alert">{issue}</p> : creating && slot && <p>첫 회차 예정 · {range(slot, zone)}</p>}
          <button className="primary" disabled={action.busy || stale || !!issue || !form.name.trim() || (creating && !nickname.trim())}>
            {creating ? '스터디 만들기' : '설정 저장'}
          </button>
          {action.status}
        </section>
        {!creating && <section className="panel stack">
          <h2>구성원 초대</h2>
          <p className="muted">새로 발급하면 기존 초대 링크는 사용할 수 없어요.</p>
          <button type="button" disabled={action.busy || stale} onClick={issueInvite}><Link2 size={18}/>초대 링크 발급</button>
          {invite && !stale && <LinkCopy api={api} link={invite}/>}
        </section>}
      </div>
    </form>
  </div>;
}
