'use client';

import { Activity as KeepState, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Bell, CalendarDays, CircleEllipsis, History, Megaphone, Settings2, UsersRound } from 'lucide-react';
import type { Account, Api, ListPosition, MeetingTarget, ScreenProps } from './types.ts';
import type { Platform } from './platform.ts';
import { accessLink, client, failure } from './api.ts';
import { listPosition, message, restorePosition } from './Common.tsx';
import Activity from './Activity.tsx';
import Access, { type Entry, type Recovery } from './Access.tsx';
import Board from './Board.tsx';
import Settings from './Settings.tsx';
import { Inbox, Profile } from './Profile.tsx';
import StudyArt from './StudyArt.tsx';

const tabs = [
  ['current', '현재', CalendarDays], ['history', '기록', History], ['members', '구성원', UsersRound],
  ['board', '게시판', Megaphone], ['more', '더보기', CircleEllipsis],
] as const;
type Page = Exclude<ScreenProps['page'], 'meeting'> | 'board' | 'more' | 'settings' | 'inbox';
type Route = {
  page: Page; id?: number; meeting?: number; target?: MeetingTarget;
  closed?: { id: number; round_no: number };
};
const titles = {
  current: '현재 회차', history: '기록', members: '구성원', board: '게시판', more: '내 설정',
  settings: '운영 설정', inbox: '알림함',
};

function Brand({ compact = false }: { compact?: boolean }) {
  return <div className="brand"><span aria-hidden="true"><i/><i/><i/></span>{!compact && 'Shaller'}</div>;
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
    let link: ReturnType<typeof accessLink> = null;
    try {
      link = url ? accessLink(url) : null;
      if (link && link.kind === 'recovery') {
        const recovery = await api.send<Recovery>('POST', 'recovery/open', { secret: link.secret });
        if (active()) setEntry({ api, recovery });
        return;
      }
      const account = await api.get<Account>('study').catch(error => {
        if (error.status !== 401) throw error;
      });
      if (!active()) return;
      if (account) return setEntry({ api, account, signedInInvite: link?.kind === 'invite' });
      if (url && !link) throw failure(422, 'invalid_link');
      if (link) {
        const { valid } = await api.send<{ valid: boolean }>('POST', 'invite/preview', { secret: link.secret });
        if (!valid) throw failure(422, 'invalid_invite');
      }
      if (active()) setEntry({ api, invite: link ? link.secret : undefined, login });
    } catch (e) {
      const invalid = (e as { code?: string }).code === 'invalid_invite';
      const inviteProblem = url && link?.kind === 'invite'
        ? { retry: invalid ? undefined : () => void enter(url) } : undefined;
      if (active()) setEntry({ api, error: message(e), inviteProblem });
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
  if (!entry?.account) return <main className="access"><section className="panel entry-card">
    <div className="entry-intro"><Brand/><StudyArt/></div>
    <div className="stack entry-body">
      {entry ? <Access key={epoch.current} entry={entry} enter={() => void enter()}
        recovered={() => void enter(undefined, true)} platform={platform}/>
        : <p role="status">접속 확인 중…</p>}
    </div>
  </section></main>;
  return <Workspace key={epoch.current} initial={entry.account} api={api} enter={enter} signedInInvite={entry.signedInInvite}
    platform={platform} device={device} push={push} clearPush={() => setPush(undefined)}/>;
}

function Workspace({ initial, api, enter, platform, push, device, clearPush, signedInInvite }: {
  initial: Account; api: Api; enter: () => void; platform?: Platform;
  push?: string; device?: string; clearPush: () => void; signedInInvite?: boolean;
}) {
  const [account, setAccount] = useState(initial);
  const [showInviteHint, setShowInviteHint] = useState(signedInInvite);
  const [route, navigate] = useState<Route>({ page: 'current' });
  const { page, id, meeting, target, closed } = route;
  const title = meeting ? (target === 'records' ? '회차 출석부' : '회차 상세') : titles[page];
  const main = useRef<HTMLElement>(null);
  const rail = useRef<HTMLElement>(null);
  const [bottomNav, setBottomNav] = useState(false);
  const origin = useRef<ListPosition>(null);
  const [error, setError] = useState('');
  const [online, setOnline] = useState(navigator.onLine);
  const { me, study, admin } = account;
  const go = useCallback((page: Page | 'meeting', id?: number, from?: ListPosition, target?: MeetingTarget) => {
    if (page === 'meeting') {
      origin.current = from ?? null;
      navigate(previous => ({ ...previous, meeting: id, target }));
    } else {
      origin.current = null;
      navigate({ page, id });
    }
  }, []);
  function back() { navigate({ page, id, closed }); }
  useLayoutEffect(() => {
    document.title = title + ' · Shaller';
    restorePosition(meeting ? null : origin.current);
    if (!meeting) origin.current = null;
  }, [route, title, meeting]);
  useLayoutEffect(() => {
    const bar = rail.current!;
    const resize = new ResizeObserver(() => {
      setBottomNav(window.matchMedia('(max-width: 799px)').matches);
      document.documentElement.style.setProperty('--tab-height', bar.offsetHeight + 'px');
    });
    resize.observe(bar);
    return () => {
      resize.disconnect();
      document.documentElement.style.removeProperty('--tab-height');
    };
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
  const current = !meeting && page === 'current';
  const selected = bottomNav && page === 'settings' ? 'more' : page;
  return <div className="workspace">
    <button className="skip" onClick={() => main.current?.focus()}>본문 바로가기</button>
    <aside className="rail" ref={rail}>
      <Brand/>
      <nav aria-label="스터디 메뉴">{tabs.map(([tab, label, Icon]) =>
        <button key={tab} aria-current={selected === tab ? 'page' : undefined}
          onClick={() => meeting && tab === page ? back() : go(tab)}>
          <Icon size={21}/>{label}
        </button>)}</nav>
      {admin && <button className="manage" aria-current={selected === 'settings' ? 'page' : undefined}
        onClick={() => go('settings')}><Settings2 size={20}/>운영 설정</button>}
      <div className="identity"><strong>{me.nickname}</strong><small>{admin ? '운영자' : '구성원'}</small></div>
    </aside>
    <div className="content">
      <header className="mast">{current ? <><Brand compact/><h1>{study.name}</h1></> : <strong>{study.name}</strong>}
        <button aria-label="알림함" aria-current={page === 'inbox' ? 'page' : undefined}
          onClick={() => meeting && page === 'inbox' ? back() : go('inbox')}><Bell size={21}/></button>
      </header>
      {!online && <p role="alert">오프라인 상태예요. 연결 후 다시 시도해 주세요.</p>}
      {error && <p role="alert">{error} <button onClick={refresh}>다시 확인</button></p>}
      <main ref={main} tabIndex={-1} aria-label={title}>
        {/* Keep the originating list, month, drafts and selection while detail is open.
            React reconnects its data effects when the list becomes visible again. */}
        <KeepState mode={meeting ? 'hidden' : 'visible'}>
          {page === 'current' && showInviteHint && <div className="row study-notice">
            <span role="status">로그인 중인 {me.nickname}님의 스터디를 열었어요. 새 계정으로 참여하려면 더보기에서 로그아웃한 뒤 초대 링크를 다시 여세요.</span>
            <button className="back-link" onClick={() => setShowInviteHint(false)}>확인</button>
          </div>}
          {closed && <div className="row study-notice">
            <span role="status">{closed.round_no}회차를 종료하고 다음 회차를 열었어요.</span>
            <button className="back-link" onClick={event => go('meeting', closed.id, listPosition(event.currentTarget))}>
              {closed.round_no}회차 기록 보기
            </button>
          </div>}
          {page === 'board' ? <Board {...account} api={api}/> :
            page === 'settings' ? admin && <Settings study={study} api={api} refresh={refresh}/> :
            page === 'inbox' ? <Inbox api={api} zone={study.zone} go={go} push={push} clearPush={clearPush}/> :
            page === 'more' ? <Profile {...account} api={api} platform={platform} refresh={refresh}
              manage={() => go('settings')} logout={() => enter()}/> :
            <Activity key={closed?.id} {...account} api={api} page={page} id={id} go={go} refresh={refresh}/>}
        </KeepState>
        {meeting && <Activity {...account} api={api} page="meeting" id={meeting} target={target} go={go} refresh={refresh}
          onClosed={closed => {
            origin.current = null;
            navigate(previous => previous.meeting === closed.id ? { page: 'current', closed } : previous);
          }}
          back={{ label: titles[page] + (page === 'current' ? '로' : '으로'), returnToList: back }}/>}
      </main>
    </div>
  </div>;
}
