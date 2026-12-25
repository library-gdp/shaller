'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, CalendarDays, CircleEllipsis, History, Megaphone, Settings2, UsersRound } from 'lucide-react';
import type { Account, Api, ScreenProps } from './types.ts';
import type { Platform } from './platform.ts';
import { accessLink, client, failure } from './api.ts';
import { LinkCopy, message, useAction } from './Common.tsx';
import Activity from './Activity.tsx';
import { PersonalLink } from './Members.tsx';
import Board from './Board.tsx';
import Settings from './Settings.tsx';
import { Inbox, Profile } from './Profile.tsx';

const tabs = [
  ['current', '현재', CalendarDays], ['history', '기록', History], ['members', '구성원', UsersRound],
  ['board', '게시판', Megaphone], ['more', '더보기', CircleEllipsis],
] as const;
type Page = ScreenProps['page'] | 'board' | 'more' | 'settings' | 'inbox';
type Entry = { api: Api; reissuing?: boolean; reissued?: string; account?: Account; link?: ReturnType<typeof accessLink>; error?: string };

function Brand() {
  return <div className="brand"><span aria-hidden="true"><i/><i/><i/></span>Shaller</div>;
}

function Access({ entry, enter, platform }: { entry?: Entry; enter: (url?: string) => void; platform?: Platform }) {
  const [nickname, setNickname] = useState('');
  const [personal, setPersonal] = useState('');
  const action = useAction();
  const [uncertain, setUncertain] = useState(false);
  const invite = entry?.link?.kind === 'invite';
  const current = entry?.account;
  return <main className="access"><section className="panel stack">
    <Brand/>
    {!entry ? <p role="status">접속 확인 중…</p> : entry.reissuing ? <p role="status">개인 링크 재발급 중…</p> : entry.reissued ? <>
      <h1>새 개인 링크를 보관하세요</h1>
      <p>모든 기기에서 로그아웃됐어요. 이 링크는 본인만 보관하고 다시 접속할 때 사용하세요.</p>
      <PersonalLink api={entry.api} link={entry.reissued}/>
      <button className="primary" onClick={() => enter(entry.reissued)}>보관했어요 · 다시 접속</button>
    </> : personal ? <>
      <h1>개인 링크를 보관하세요</h1>
      <LinkCopy api={entry.api} link={personal} personal/>
      {action.status}
      <button className="primary" disabled={action.busy} onClick={() => enter()}>보관했어요</button>
    </> : entry.link ? <form className="stack" onSubmit={e => {
      e.preventDefault();
      if (uncertain) return;
      void action.run(async () => {
        const result = await entry.api.send<{ token: string; personal_link?: string }>('POST',
          invite ? 'join' : 'sessions', { secret: entry.link!.secret, ...(invite && { nickname: nickname.trim() }) })
          .catch(error => {
            if (invite && error.status === 0 && error.code !== 'offline') setUncertain(true);
            throw error;
          });
        if (result.personal_link) setPersonal(result.personal_link);
        await platform?.writeToken(result.token);
        if (!result.personal_link) enter();
      });
    }}>
      <h1>{invite ? '스터디 초대' : '개인 링크로 접속'}</h1>
      {invite && <>
        <p className="muted">이미 가입했다면 초대 대신 개인 링크를 열어 주세요.</p>
        <label>닉네임<input required maxLength={100} value={nickname} onChange={e => setNickname(e.target.value)}/></label>
      </>}
      {current && <label className="row"><input type="checkbox" required/>
        {current.study.name}의 개인 링크를 보관했어요. 이 기기의 접속을 전환합니다.</label>}
      {action.status}
      {uncertain ? <>
        <p>가입 결과를 확인할 수 없어요. 운영자에게 가입 여부를 확인하고 이미 가입됐다면 개인 링크 재발급을 요청해 주세요.</p>
        <button type="button" onClick={() => enter()}>접속 다시 확인</button>
      </> : <button className="primary" disabled={action.busy || (invite && !nickname.trim())}>계속</button>}
      {current && <button type="button" disabled={action.busy} onClick={() => enter()}>전환 취소</button>}
    </form> : <>
      <h1>스터디에 접속하기</h1>
      {entry.error && <p role="alert">{entry.error}</p>}
      <p>처음이라면 초대 링크를, 다시 접속하려면 개인 링크를 열어 주세요.</p>
      <p className="muted">링크를 잃어버렸다면 운영자에게 재발급을 요청하세요.</p>
      <button onClick={() => enter()}>{current ? '기존 스터디로 돌아가기' : '접속 다시 확인'}</button>
    </>}
  </section></main>;
}

export default function App({ platform }: { platform?: Platform }) {
  const [entry, setEntry] = useState<Entry>();
  const epoch = useRef(0);
  const awaitingBackup = useRef(false);
  const [push, setPush] = useState<string>();
  const [device, setDevice] = useState<string>();
  const enter = useCallback(async (url?: string) => {
    const request = ++epoch.current;
    const active = () => request === epoch.current;
    setEntry(undefined);
    setPush(undefined);
    const api = client(platform, undefined, active);
    let account: Account | undefined;
    try {
      const link = url && accessLink(url);
      const preview = link && await api.send<{ valid: boolean; same: boolean }>('POST', 'links/preview', link);
      try { account = await api.get<Account>('study'); }
      catch (e) { if ((e as { status?: number }).status !== 401) throw e; }
      if (!active()) return;
      if (url && (!preview || !preview.valid)) throw failure(422, 'invalid_link');
      if (link && preview && !preview.same) setEntry({ api, link, account });
      else setEntry({ api, account });
    } catch (e) {
      if (active()) setEntry({ api, account, error: message(e) });
    }
  }, [platform]);
  useEffect(() => {
    const win = window as Window & { shallerLink?: string };
    function externalLink(url?: string) {
      if (!awaitingBackup.current) void enter(url);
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
  if (!entry?.account || entry.link || entry.error) {
    return <Access key={epoch.current} entry={entry} enter={url => {
      awaitingBackup.current = false;
      void enter(url);
    }} platform={platform}/>;
  }
  async function onSelfReissue(version: number) {
    // 기존 세션의 401 응답이 재발급 결과를 지우지 않도록 요청 전에 작업 화면을 분리한다.
    const request = ++epoch.current;
    const active = () => request === epoch.current;
    awaitingBackup.current = true;
    const isolated = client(platform, member, active);
    setEntry({ api: isolated, reissuing: true });
    try {
      const result = await isolated.send<{ personal_link: string }>('POST', 'members/' + member + '/reissue', {}, version);
      if (active()) setEntry({ api: isolated, reissued: result.personal_link });
    } catch (error) {
      if (!active()) return;
      awaitingBackup.current = false;
      setEntry({ api: isolated, error: message(error) });
    }
  }
  return <Workspace onSelfReissue={onSelfReissue} key={epoch.current} initial={entry.account} api={api} enter={enter}
    platform={platform} device={device} push={push} clearPush={() => setPush(undefined)}/>;
}

function Workspace({ initial, api, enter, platform, push, device, clearPush, onSelfReissue }: {
  onSelfReissue: ScreenProps['onSelfReissue'];
  initial: Account; api: Api; enter: (url?: string) => void; platform?: Platform;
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
          page === 'settings' ? admin && <Settings study={study} api={api} enter={enter} refresh={refresh}/> :
          page === 'inbox' ? <Inbox api={api} zone={study.zone} go={go} push={push} clearPush={clearPush}/> :
          page === 'more' ? <Profile {...account} api={api} platform={platform} refresh={refresh}
            manage={() => go('settings')} logout={() => enter()}/> :
          <Activity onSelfReissue={onSelfReissue} {...account} api={api} page={page} id={id} go={go} refresh={refresh}/>}
      </main>
    </div>
  </div>;
}
