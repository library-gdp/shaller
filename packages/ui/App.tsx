'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, CalendarDays, CircleEllipsis, History, Megaphone, Settings2, UsersRound } from 'lucide-react';
import type { Account, Api, ScreenProps } from './types.ts';
import type { Platform } from './platform.ts';
import { accessLink, client, failure } from './api.ts';
import { message } from './Common.tsx';
import Activity from './Activity.tsx';
import Access, { type Entry, type Recovery } from './Access.tsx';
import Board from './Board.tsx';
import Settings from './Settings.tsx';
import { Inbox, Profile } from './Profile.tsx';

const tabs = [
  ['current', '현재', CalendarDays], ['history', '기록', History], ['members', '구성원', UsersRound],
  ['board', '게시판', Megaphone], ['more', '더보기', CircleEllipsis],
] as const;
type Page = ScreenProps['page'] | 'board' | 'more' | 'settings' | 'inbox';

function Brand() {
  return <div className="brand"><span aria-hidden="true"><i/><i/><i/></span>Shaller</div>;
}

export default function App({ platform }: { platform?: Platform }) {
  const [entry, setEntry] = useState<Entry>();
  const epoch = useRef(0);
  const [push, setPush] = useState<string>();
  const [device, setDevice] = useState<string>();
  const enter = useCallback(async (url?: string, login = false) => {
    const request = ++epoch.current;
    const active = () => request === epoch.current;
    setEntry(undefined);
    setPush(undefined);
    const api = client(platform, undefined, active);
    try {
      const link = url && accessLink(url);
      if (link && link.kind === 'recovery') {
        const recovery = await api.send<Recovery>('POST', 'recovery/open', { secret: link.secret });
        if (active()) setEntry({ api, recovery });
        return;
      }
      const account = await api.get<Account>('study').catch(error => {
        if (error.status !== 401) throw error;
      });
      if (!active()) return;
      if (account) return setEntry({ api, account });
      if (url && !link) throw failure(422, 'invalid_link');
      if (link) {
        const { valid } = await api.send<{ valid: boolean }>('POST', 'invite/preview', { secret: link.secret });
        if (!valid) throw failure(422, 'invalid_link');
      }
      if (active()) setEntry({ api, invite: link ? link.secret : undefined, login });
    } catch (e) {
      if (active()) setEntry({ api, error: message(e) });
    }
  }, [platform]);
  useEffect(() => {
    const win = window as Window & { shallerLink?: string };
    function externalLink(url?: string) {
      void enter(url);
    }
    function receive() {
      const url = win.shallerLink ?? (location.hash ? location.href : undefined);
      if (location.hash) history.replaceState(history.state, '', location.pathname);
      delete win.shallerLink;
      externalLink(url);
    }
    // Preserve the one-time fragment when development StrictMode repeats the effect.
    if (!epoch.current) receive();
    if (!platform) window.addEventListener('hashchange', receive);
    const off = [platform?.onLink(externalLink), platform?.onDevice(setDevice), platform?.onPush(setPush)];
    return () => {
      window.removeEventListener('hashchange', receive);
      off.forEach(stop => stop?.());
    };
  }, [enter, platform]);
  const member = entry?.account?.me.id;
  const api = useMemo(() => {
    const id = epoch.current;
    return client(platform, member, () => id === epoch.current, () => void enter());
  }, [platform, member, enter, entry?.api]);
  if (!entry?.account) return <main className="access"><section className="panel stack">
    <Brand/>
    {entry ? <Access key={epoch.current} entry={entry} enter={() => void enter()}
      recovered={() => void enter(undefined, true)} platform={platform}/>
      : <p role="status">접속 확인 중…</p>}
  </section></main>;
  return <Workspace key={epoch.current} initial={entry.account} api={api} enter={enter}
    platform={platform} device={device} push={push} clearPush={() => setPush(undefined)}/>;
}

function Workspace({ initial, api, enter, platform, push, device, clearPush }: {
  initial: Account; api: Api; enter: () => void; platform?: Platform;
  push?: string; device?: string; clearPush: () => void;
}) {
  const [account, setAccount] = useState(initial);
  const [{ page, id }, navigate] = useState<{ page: Page; id?: number }>({ page: 'current' });
  const [error, setError] = useState('');
  const [online, setOnline] = useState(navigator.onLine);
  const { me, study, admin } = account;
  const go = useCallback((page: Page, id?: number) => {
    navigate({ page, id });
    window.scrollTo(0, 0);
  }, []);
  const request = useRef(0);
  const refresh = useCallback(() => {
    const id = ++request.current;
    api.get<Account>('study').then(next => {
      if (id !== request.current) return;
      setError('');
      setAccount(next);
    }).catch(e => { if (id === request.current) setError(message(e)); });
  }, [api]);
  useEffect(() => {
    const reconnect = () => { setOnline(true); refresh(); };
    const offline = () => setOnline(false);
    window.addEventListener('online', reconnect);
    window.addEventListener('offline', offline);
    return () => {
      window.removeEventListener('online', reconnect);
      window.removeEventListener('offline', offline);
    };
  }, [refresh]);
  useEffect(() => {
    if (device !== undefined && online) api.send('PUT', 'devices/current', { push_token: device || null })
      .catch(() => setError('푸시 등록에 실패했어요. 알림함에서 확인할 수 있어요.'));
  }, [api, device, online]);
  useEffect(() => { if (push) go('inbox'); }, [push, go]);
  const selected = page === 'meeting' ? 'current' : page;
  return <div className="workspace">
    <aside className="rail">
      <Brand/>
      <nav aria-label="스터디 메뉴">{tabs.map(([tab, label, Icon]) =>
        <button key={tab} aria-current={selected === tab ? 'page' : undefined} onClick={() => go(tab)}>
          <Icon size={21}/>{label}
        </button>)}</nav>
      {admin && <button className="manage" aria-current={page === 'settings' ? 'page' : undefined}
        onClick={() => go('settings')}><Settings2 size={20}/>운영 설정</button>}
      <div className="identity"><strong>{me.nickname}</strong><small>{admin ? '운영자' : '구성원'}</small></div>
    </aside>
    <div className="content">
      <header className="mast">{page === "current" ? <Brand/> : <strong>{study.name}</strong>}
        <button aria-label="알림함" aria-current={page === 'inbox' ? 'page' : undefined} onClick={() => go('inbox')}><Bell size={21}/></button>
      </header>
      {!online && <p role="alert">오프라인 상태예요. 연결 후 다시 시도해 주세요.</p>}
      {error && <p role="alert">{error} <button onClick={refresh}>다시 확인</button></p>}
      <main>
        {page === 'board' ? <Board {...account} api={api}/> :
          page === 'settings' ? admin && <Settings study={study} api={api} refresh={refresh}/> :
          page === 'inbox' ? <Inbox api={api} zone={study.zone} go={go} push={push} clearPush={clearPush}/> :
          page === 'more' ? <Profile {...account} api={api} platform={platform} refresh={refresh}
            manage={() => go('settings')} logout={() => enter()}/> :
          <Activity {...account} api={api} page={page} id={id} go={go} refresh={refresh}/>}
      </main>
    </div>
  </div>;
}
