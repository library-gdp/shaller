import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, ChevronRight, Moon, Settings2, Sun } from 'lucide-react';
import type { Page } from '../contracts/common.ts';
import type { Kind } from '../contracts/social.ts';
import type { Account, Api, ScreenProps } from './types.ts';
import type { Platform } from './platform.ts';
import { date, listPosition, useAction, useList } from './Common.tsx';

const labels: Record<Kind, string> = {
  reminder: '스터디 하루 전', unanswered: '참석 미응답', changed: '일정 변경·이월', signup: '발표 신청',
  material: '발표 자료 등록', warning: '발표 의무 경고', preview: '다음 출석 시 미발표 경고 예고', joined: '새 구성원 가입',
};
type Notice = { id: number; kind: Kind; created_at: number; target: string; invalid: boolean };

export function Inbox({ api, zone, go, push, clearPush }: {
  api: Api; zone: string; go: ScreenProps['go']; push?: string; clearPush(): void;
}) {
  const load = useCallback((cursor: number) => api.get<Page<Notice>>('inbox?cursor=' + cursor), [api]);
  const list = useList(load);
  const action = useAction();
  const [withdrawn, setWithdrawn] = useState(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  function open(id: string, button?: HTMLButtonElement) {
    // Validation disables the clicked button. A push has no originating list item.
    const from = button && listPosition(button);
    void action.run(async () => {
      let cursor: number | null = 0;
      while (cursor !== null) {
        const page: Page<Notice> = await load(cursor);
        if (!active.current) return;
        const current = page.items.find(n => String(n.id) === id);
        if (current) {
          const target = /^\/(meetings|members)\/(\d+)$/.exec(current.target);
          if (!current.invalid && target) {
            if (target[1] === 'members') return go('members', Number(target[2]), from);
            const section = current.kind === 'unanswered' ? 'response' :
              current.kind === 'material' || current.kind === 'signup' ? 'talks' : undefined;
            return go('meeting', Number(target[2]), from, section);
          }
          break;
        }
        cursor = page.next;
      }
      setWithdrawn(true);
      await list.refresh();
    });
  }
  useEffect(() => {
    if (push) { clearPush(); open(push); }
  }, [push]);
  return <div className="stack">
    <h1>알림함</h1>
    {action.status}
    {withdrawn && <p role="status">더 이상 유효하지 않은 알림이에요. 목록을 갱신했어요.</p>}
    <section className="panel stack">
      {list.empty && <p className="muted">아직 받은 알림이 없어요.</p>}
      {list.items.map(n => <button key={n.id} className="notice" disabled={action.busy}
        onClick={event => open(String(n.id), event.currentTarget)}>
        <Bell size={18}/><span>{labels[n.kind]}{n.invalid && ' · 철회됨'}<small>{date(n.created_at, zone)}</small></span>
        <ChevronRight size={18}/>
      </button>)}
      {list.tail}
    </section>
  </div>;
}

type Preference = { kind: Kind; enabled: boolean; version: number };
function Preferences({ api, platform }: { api: Api; platform?: Platform }) {
  const [items, set] = useState<Preference[]>();
  const action = useAction();
  const permission = useAction();
  const [notice, setNotice] = useState('');
  const load = async () => set((await api.get<{ items: Preference[] }>('preferences')).items);
  useEffect(() => {
    const refresh = () => void action.run(load);
    refresh();
    window.addEventListener('online', refresh);
    return () => window.removeEventListener('online', refresh);
  }, [api]);
  return <section className="panel stack">
    <h2>알림 수신</h2>
    {items?.map(p => <label className="toggle" key={p.kind}>{labels[p.kind]}
      <input type="checkbox" role="switch" checked={p.enabled} disabled={action.busy} onChange={e => {
        const enabled = e.target.checked;
        void action.run(async () => {
          try {
            const updated = await api.send<Preference>('PUT', 'preferences', { kind: p.kind, enabled }, p.version);
            set(items.map(i => i.kind === p.kind ? updated : i));
          } catch (e) { await load(); throw e; }
        });
      }}/>
    </label>)}
    {action.status}
    {!items && !action.busy && <button onClick={() => action.run(load)}>다시 불러오기</button>}
    {platform && <>
      <button disabled={permission.busy} onClick={() => permission.run(async () => {
        const granted = await platform.requestPush();
        setNotice(granted ? '푸시 권한을 허용했어요.' : '푸시 권한이 없어요. 알림함은 계속 사용할 수 있어요.');
      })}>앱 푸시 권한 요청</button>
      {permission.status}<p role="status">{notice}</p>
    </>}
  </section>;
}

function Theme() {
  const [dark, set] = useState(document.documentElement.dataset.theme === 'dark');
  const [error, warn] = useState(false);
  return <section className="panel stack"><h2>화면 테마</h2>
    <div className="row">{[false, true].map(value => {
      const theme = value ? 'dark' : 'light';
      const Icon = value ? Moon : Sun;
      return <button key={theme} aria-pressed={dark === value} onClick={() => {
        document.documentElement.dataset.theme = theme;
        set(value);
        try { localStorage.setItem('theme', theme); } catch { warn(true); }
      }}><Icon size={17}/>{value ? '다크' : '라이트'}</button>;
    })}</div>
    {error && <p role="alert">이 기기에 테마를 저장할 수 없어요.</p>}
  </section>;
}

export function Profile({ me, admin, api, platform, manage, refresh, logout }: Account & {
  api: Api; platform?: Platform; manage(): void; refresh(): void; logout(): void;
}) {
  const [nickname, change] = useState(me.nickname);
  const name = useAction();
  const rest = useAction();
  const exit = useAction();
  const [conflict, setConflict] = useState<number>();
  function leave(remove: boolean) {
    if (!confirm(remove ? `탈퇴하면 모든 기기에서 접속할 수 없어요. 활동 기록은 남습니다. ${me.nickname}님, 탈퇴할까요?` :
      '이 기기에서 로그아웃할까요?')) return;
    void exit.run(async () => {
      if (remove) {
        try { await api.send('POST', 'me/leave', {}, me.version); }
        catch (error) {
          if ((error as { status?: number }).status === 409) {
            setConflict(me.version);
            refresh();
          }
          throw error;
        }
      } else await api.send('DELETE', 'sessions/current', {});
      await platform?.writeToken(null);
      logout();
    });
  }
  return <div className="stack">
    <div className="row"><h1>내 설정</h1>{admin && <button onClick={manage}><Settings2 size={18}/>운영 설정</button>}</div>
    <div className="split">
      <div className="stack">
        <Theme/>
        <form className="panel stack" onSubmit={e => {
          e.preventDefault();
          void name.run(async () => {
            try { await api.send('PATCH', 'me', { nickname: nickname.trim() }, me.version); }
            finally { refresh(); }
          }, '닉네임을 변경했어요.');
        }}>
          <h2>내 프로필</h2>
          <p className="muted">현재 닉네임 · {me.nickname}</p>
          <label>새 닉네임<input disabled={name.busy} value={nickname} required maxLength={100} onChange={e => change(e.target.value)}/></label>
          <button disabled={name.busy || !nickname.trim() || nickname.trim() === me.nickname}>닉네임 변경</button>
          {name.status}
        </form>
        <form className="panel stack" onSubmit={e => {
          e.preventDefault();
          const period = Object.fromEntries(new FormData(e.currentTarget));
          void rest.run(async () => { await api.send('POST', 'me/rest', period); }, '휴식 기간을 등록했어요.');
        }}>
          <h2>휴식 등록</h2>
          <p className="muted">시작일과 종료일을 포함해 스터디 리마인드를 쉬어요.</p>
          <div className="fields"><label>시작일<input type="date" required name="first_day"/></label>
            <label>종료일<input type="date" required name="last_day"/></label></div>
          <button disabled={rest.busy}>휴식 등록</button>
          {rest.status}
        </form>
      </div>
      <div className="stack">
        <Preferences api={api} platform={platform}/>
        <section className="panel stack">
          <h2>접속 관리</h2>
          <button disabled={exit.busy} onClick={() => leave(false)}>로그아웃</button>
          {admin ? <small>운영자는 탈퇴할 수 없어요.</small> :
            <button className="danger" disabled={exit.busy || conflict === me.version} onClick={() => leave(true)}>스터디 탈퇴</button>}
          {exit.status}
        </section>
      </div>
    </div>
  </div>;
}
