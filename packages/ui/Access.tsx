import { useEffect, useState } from 'react';
import type { Account, Api } from './types.ts';
import type { Platform } from './platform.ts';
import { useAction } from './Common.tsx';

export type Recovery = { login_id: string; reset_token: string; expires_at: number };
export type Entry = { api: Api; account?: Account; invite?: string; login?: boolean; recovery?: Recovery; error?: string };
type Props = { entry: Entry; enter: () => void; platform?: Platform };
type Mode = 'home' | 'studies' | 'sessions' | 'join';

function NewPassword({ label }: { label: string }) {
  return <label>{label}<input type="password" name="password" required minLength={8} maxLength={128}
    placeholder="8~128자" autoComplete="new-password"/></label>;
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
    <h1>계정 복구</h1>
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
  if (entry.recovery) return <Recover api={entry.api} recovery={entry.recovery} login={recovered}/>;
  if (mode === 'home') return <>
    <h1>스터디 시작하기</h1>
    {entry.error && <p role="alert">{entry.error}</p>}
    <button className="primary" onClick={() => setMode('studies')}>스터디 만들기</button>
    <button onClick={() => setMode('sessions')}>로그인</button>
    <p className="muted">초대받았다면 운영자가 보내 준 초대 링크를 열어 스터디에 참여하세요.</p>
    {entry.error && <button onClick={enter}>접속 다시 확인</button>}
  </>;
  return <AccountForm key={mode} mode={mode} change={setMode} entry={entry} enter={enter} platform={platform}/>;
}

function AccountForm({ entry, enter, platform, mode, change }: Props & {
  mode: Exclude<Mode, 'home'>; change: (mode: Mode) => void;
}) {
  const action = useAction();
  const creating = mode === 'studies';
  const login = mode === 'sessions';
  const title = creating ? '스터디 만들기' : login ? '로그인' : '스터디 참여하기';
  async function submit(element: HTMLFormElement) {
    const form = new FormData(element);
    const credentials = { login_id: form.get('login_id'), password: form.get('password') };
    const nickname = String(form.get('nickname')).trim();
    const body = creating ? {
      ...credentials, nickname, name: String(form.get('name')).trim(),
      weekday: Number(form.get('weekday')), zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      start_min: (element.elements.namedItem('start') as HTMLInputElement).valueAsNumber / 60000,
    } : login ? credentials : { ...credentials, nickname, secret: entry.invite };
    const result = await entry.api.send<{ token: string }>('POST', mode, body);
    await platform?.writeToken(result.token);
    enter();
  }
  return <form className="stack" onSubmit={event => {
    event.preventDefault();
    const form = event.currentTarget;
    void action.run(() => submit(form));
  }}>
    <h1>{title}</h1>
    {creating && <label>스터디 이름<input name="name" required maxLength={100}/></label>}
    {!login && <label>{creating ? '운영자 닉네임' : '닉네임'}
      <input name="nickname" required maxLength={100} autoComplete="nickname"/></label>}
    <label>ID<input name="login_id" autoComplete="username" autoCapitalize="none" spellCheck={false}
      required pattern="\S+" title="공백 없이 입력하세요" maxLength={100}/></label>
    {login ? <label>비밀번호<input name="password" type="password" required maxLength={128}
      autoComplete="current-password"/></label> : <NewPassword label="비밀번호"/>}
    {creating && <div className="fields">
      <label>진행 요일<select name="weekday" required defaultValue="">
        <option value="" disabled>선택</option>
        {[...'월화수목금토일'].map((day, i) => <option key={day} value={i + 1}>{day}요일</option>)}
      </select></label>
      <label>시작 시간<input type="time" name="start" required/></label>
    </div>}
    {login && <small>ID나 비밀번호를 잊었다면 스터디 운영자에게 계정 복구 링크를 요청하세요.
      스터디 운영자는 서비스 관리자에게 요청하세요.</small>}
    {action.status}
    <button className="primary" disabled={action.busy}>{title}</button>
    {!login && <button type="button" disabled={action.busy} onClick={() => change('sessions')}>이미 계정이 있어요 · 로그인</button>}
    <button type="button" disabled={action.busy} onClick={enter}>처음으로</button>
  </form>;
}
