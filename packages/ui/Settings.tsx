import { useState } from 'react';
import type { Api, Schedule, Study } from './types.ts';
import { useAction } from './Common.tsx';

type Props = { study: Study; api: Api; refresh(): void };

function time(minutes: number) {
  return [Math.floor(minutes / 60), minutes % 60].map(v => String(v).padStart(2, '0')).join(':');
}

export default function Settings({ study, api, refresh }: Props) {
  const { name, weekday, start_min, enabled, n, m } = study;
  const [form, set] = useState<Schedule>({ name, weekday, start_min, enabled, n, m });
  const [version, accept] = useState(study.version);
  const stale = study.version > version;
  const action = useAction();
  const issue = form.m > form.n ? '최소 발표 수는 기준 출석 수보다 클 수 없어요.' : '';

  function count(field: 'n' | 'm', label: string) {
    return <label>{label}<input type="number" min={1} required
      value={Number.isNaN(form[field]) ? '' : form[field]}
      onChange={e => set({ ...form, [field]: e.target.valueAsNumber })}/></label>;
  }
  async function save() {
    try { accept((await api.send<Study>('PUT', 'study', form, version)).version); }
    finally { refresh(); }
  }
  return <div className="stack">
    <h1>운영 설정</h1>
    {stale && <section className="panel stack">
      <h2>다른 곳에서 설정을 변경했어요</h2>
      <p>최신 설정 · {study.name} · {'월화수목금토일'[weekday - 1]}요일 {time(start_min)} ·
        발표 의무 {enabled ? '켜짐' : '꺼짐'} ({m}/{n})</p>
      <button type="button" onClick={() => accept(study.version)}>확인 후 내 수정 계속하기</button>
    </section>}
    <form className="split" onSubmit={e => { e.preventDefault(); if (!stale) void action.run(save, '설정을 저장했어요.'); }}>
      <section className="panel stack">
        <h2>기본 일정</h2>
        <label>스터디명<input required maxLength={100} value={form.name} onChange={e => set({ ...form, name: e.target.value })}/></label>
        <p className="muted">{study.zone} 기준 · 일정은 다음 신규 회차부터 적용됩니다.</p>
        <label>정기 요일<select value={form.weekday} onChange={e => set({ ...form, weekday: +e.target.value })}>
          {[...'월화수목금토일'].map((d, i) => <option key={d} value={i + 1}>{d}요일</option>)}
        </select></label>
        <label>시작 시간<input type="time" required value={Number.isNaN(form.start_min) ? '' : time(form.start_min)}
          onChange={e => set({ ...form, start_min: e.target.valueAsNumber / 60000 })}/></label>
      </section>
      <section className="panel stack">
        <label className="toggle">발표 의무<input type="checkbox" role="switch" checked={form.enabled}
          onChange={e => set({ ...form, enabled: e.target.checked })}/></label>
        <div className="fields">{count('n', '기준 출석 수 (N)')}{count('m', '최소 발표 수 (M)')}</div>
        <p className="muted">회차 종료 때 최근 N회 출석 중 발표가 M회 미만이면 경고가 추가돼요.
          의무를 켜거나 활성 규칙을 바꾸면 평가 구간과 경고가 초기화됩니다.</p>
        {issue && <p role="alert">{issue}</p>}
        <button className="primary" disabled={action.busy || stale || !!issue || !form.name.trim()}>설정 저장</button>
        {action.status}
      </section>
    </form>
  </div>;
}
