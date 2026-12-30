import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, LogIn, MailOpen, Plus } from 'lucide-react';
import type { Account, Api } from './types.ts';
import type { Platform } from './platform.ts';
import { useAction } from './Common.tsx';

export type Recovery = { login_id: string; reset_token: string; expires_at: number };
export type Entry = {
  api: Api; account?: Account; invite?: string; login?: boolean; recovery?: Recovery; error?: string;
  inviteProblem?: { retry?: () => void }; signedInInvite?: boolean;
};
type InviteDraft = { nickname: string; loginId: string };
type Props = { entry: Entry; enter: () => void; platform?: Platform };
type Mode = 'home' | 'studies' | 'sessions' | 'join';

function Heading({ children }: { children: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    document.title = children + ' · Shaller';
    heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [children]);
  return <h1 ref={heading} tabIndex={-1}>{children}</h1>;
}

function NewPassword({ label }: { label: string }) {
  return <div>
    <div className="field-label"><label htmlFor="password">{label}</label><small id="pw-rule">8~128자</small></div>
    <input id="password" type="password" name="password" required minLength={8} maxLength={128}
      aria-describedby="pw-rule" autoComplete="new-password"/>
  </div>;
}

function Recover({ api, recovery, login }: {
  api: Api; recovery: Recovery; login: () => void;
}) {
  const action = useAction();
  const [expired, setExpired] = useState(() => recovery.expires_at * 1000 <= Date.now());
  useEffect(() => {
    const timer = window.setTimeout(() => setExpired(true), recovery.expires_at * 1000 - Date.now());
    return () => window.clearTimeout(timer);
  }, [recovery]);
  function finish(password?: string) {
    void action.run(async () => {
      try { await api.send('POST', 'recovery/finish', { reset_token: recovery.reset_token, password }); }
      catch (error) {
        if ((error as { code?: string }).code === 'invalid_link') setExpired(true);
        throw error;
      }
      login();
    });
  }
  return <>
    <Heading>계정 복구</Heading>
    {expired ? <>
      <p role="alert">복구 권한이 만료되거나 취소됐어요. 비밀번호를 변경하려면 새 링크를 요청해 주세요.</p>
      <button onClick={login}>로그인으로 이동</button>
    </> : <>
      <p>내 ID · <strong>{recovery.login_id}</strong></p>
      <button className="primary" disabled={action.busy} onClick={() => finish()}>기존 비밀번호로 로그인하기</button>
      <form className="stack" onSubmit={event => {
        event.preventDefault();
        finish(String(new FormData(event.currentTarget).get('password')));
      }}>
        <NewPassword label="새 비밀번호 (선택)"/>
        <small>비밀번호를 바꾸면 모든 기기에서 로그아웃됩니다.</small>
        <button disabled={action.busy}>비밀번호 변경 후 로그인하기</button>
      </form>
      {action.status}
    </>}
  </>;
}

export default function Access({ entry, enter, platform, recovered }: Props & { recovered: () => void }) {
  const [mode, setMode] = useState<Mode>(entry.invite ? 'join' : entry.login ? 'sessions' : 'home');
  const [draft, setDraft] = useState<InviteDraft>();
  if (entry.recovery) return <Recover api={entry.api} recovery={entry.recovery} login={recovered}/>;
  if (mode === 'home' && entry.inviteProblem) return <>
    <Heading>스터디 초대</Heading>
    <p role="alert">{entry.error}</p>
    {entry.inviteProblem.retry && <button className="primary" onClick={entry.inviteProblem.retry}>초대 다시 확인</button>}
    <button onClick={() => setMode('sessions')}><LogIn size={18}/>기존 계정으로 로그인</button>
    <button className="back-link" onClick={enter}><ArrowLeft size={16}/>처음으로</button>
  </>;
  if (mode === 'home') return <>
    <div className="entry-home">
      <Heading>스터디 시작하기</Heading>
      <p>모임 일정을 정하고 출석과 발표 자료를 한곳에서 관리하세요.</p>
    </div>
    {entry.error && <p role="alert">{entry.error}</p>}
    <button className="primary" onClick={() => setMode('studies')}><Plus size={19}/>스터디 만들기</button>
    <button onClick={() => setMode('sessions')}><LogIn size={18}/>로그인</button>
    <div className="invite-guide">
      <MailOpen size={20}/>
      <div><strong>초대받으셨나요?</strong><small>운영자가 보낸 초대 링크를 열어 참여하세요.</small></div>
    </div>
    {entry.error && <button onClick={enter}>접속 다시 확인</button>}
  </>;
  return <AccountForm key={mode} mode={mode} change={setMode} entry={entry} enter={enter} platform={platform}
    draft={draft} remember={setDraft}/>;
}

function AccountForm({ entry, enter, platform, mode, change, draft, remember }: Props & {
  mode: Exclude<Mode, 'home'>; change: (mode: Mode) => void;
  draft?: InviteDraft; remember: (draft: InviteDraft) => void;
}) {
  const action = useAction();
  const creating = mode === 'studies';
  const login = mode === 'sessions';
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const title = creating ? '스터디 만들기' : login ? '로그인' : '스터디 참여하기';
  async function submit(element: HTMLFormElement) {
    const form = new FormData(element);
    const credentials = { login_id: form.get('login_id'), password: form.get('password') };
    const nickname = String(form.get('nickname')).trim();
    const body = creating ? {
      ...credentials, nickname, name: String(form.get('name')).trim(),
      weekday: Number(form.get('weekday')), zone,
      start_min: (element.elements.namedItem('start') as HTMLInputElement).valueAsNumber / 60000,
    } : login ? credentials : { ...credentials, nickname, secret: entry.invite };
    const result = await entry.api.send<{ token: string }>('POST', mode, body);
    await platform?.writeToken(result.token);
    enter();
  }
  return <form className="stack entry-form" onSubmit={event => {
    event.preventDefault();
    const form = event.currentTarget;
    void action.run(() => submit(form));
  }}>
    <div className="row">
      <Heading>{title}</Heading>
      <button className="back-link" type="button" disabled={action.busy}
        onClick={login && entry.invite ? () => change('join') : enter}>
        <ArrowLeft size={16}/>{login && entry.invite ? '초대로 돌아가기' : '처음으로'}
      </button>
    </div>
    {mode === 'join' && <small>새 계정으로 참여하면 이번 모임 일정을 확인하고 참석 여부를 알릴 수 있어요.</small>}
    {creating && <small>첫 회차가 만들어지면 초대 링크로 구성원을 모을 수 있어요.</small>}
    {creating && <label>스터디 이름<input name="name" required maxLength={100}/></label>}
    {!login && <label>{creating ? '운영자 닉네임' : '닉네임'}
      <input name="nickname" defaultValue={draft?.nickname} required maxLength={100} autoComplete="nickname"/></label>}
    <div>
      <div className="field-label"><label htmlFor="login-id">ID</label>
        {!login && <small id="id-rule">공백 없이 1~100자</small>}
      </div>
      <input id="login-id" name="login_id" defaultValue={draft?.loginId} autoComplete="username" autoCapitalize="none" spellCheck={false}
        aria-describedby={login ? undefined : 'id-rule'} required pattern="\S+" title="공백 없이 입력하세요" maxLength={100}/>
    </div>
    {login ? <label>비밀번호<input name="password" type="password" required maxLength={128}
      autoComplete="current-password"/></label> : <NewPassword label="비밀번호"/>}
    {creating && <div>
      <div className="fields">
        <label>진행 요일<select name="weekday" required defaultValue="">
          <option value="" disabled>선택</option>
          {[...'월화수목금토일'].map((day, i) => <option key={day} value={i + 1}>{day}요일</option>)}
        </select></label>
        <label>시작 시간<input type="time" name="start" required/></label>
      </div>
      <small className="zone-note">기기 시간대({zone})를 기준으로 매주 진행해요.</small>
    </div>}
    {login && <small>ID나 비밀번호를 잊었다면 스터디 운영자에게 계정 복구 링크를 요청하세요.
      스터디 운영자는 서비스 관리자에게 요청하세요.</small>}
    {action.status}
    <button className="primary" disabled={action.busy}>{title}</button>
    {!login && <button className="back-link" type="button" disabled={action.busy}
      onClick={event => {
        if (entry.invite) {
          const form = new FormData(event.currentTarget.form!);
          remember({ nickname: String(form.get('nickname')), loginId: String(form.get('login_id')) });
        }
        change('sessions');
      }}>이미 계정이 있어요 · 로그인</button>}
  </form>;
}
