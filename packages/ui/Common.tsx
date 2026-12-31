import { useEffect, useRef, useState } from 'react';
import { Copy, Share2 } from 'lucide-react';
import { failure } from './api.ts';
import type { Api, ListPosition } from './types.ts';
import type { Page } from '../contracts/common.ts';

export function message(error: unknown) {
  return error instanceof Error && 'status' in error ? error.message : '처리하지 못했어요. 다시 시도해 주세요.';
}

export function useAction() {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  async function run(action: () => Promise<void>, success = '') {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setNote('');
    try {
      await action();
      setNote(success);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  return { run, busy, status: error ? <p role="alert">{error}</p> :
    (busy || note) && <p role="status">{busy ? '처리 중…' : note}</p> };
}

export function LinkCopy({ api, link, recovery = false }: { api: Api; link: string; recovery?: boolean }) {
  const action = useAction();
  const label = recovery ? '계정 복구 링크' : '초대 링크';
  const share = api.share;
  const manual = useRef<HTMLDetailsElement>(null);
  async function copy() {
    try {
      await api.copy(link);
    } catch (error) {
      if (!manual.current) throw error;
      manual.current.open = true;
      manual.current.querySelector('input')?.focus();
      throw failure(0, 'copy_unavailable');
    }
  }
  const input = <input readOnly value={link} aria-label={label} onFocus={e => e.target.select()} />;
  return <div className="stack">
    {recovery && input}
    <div className="row">
      <button type="button" className={recovery ? '' : 'primary'} disabled={action.busy}
        onClick={() => action.run(copy, recovery ? '복사했어요.' : '복사했어요. 초대할 사람에게 붙여넣어 보내세요.')}>
        <Copy size={17}/>{label} 복사
      </button>
      {!recovery && share && <button type="button" disabled={action.busy} onClick={() => action.run(() => share(link))}>
        <Share2 size={17}/>공유
      </button>}
    </div>
    {action.status}
    {!recovery && <details ref={manual}>
      <summary>링크 직접 복사</summary>
      {input}
    </details>}
  </div>;
}

export function date(seconds: number, timeZone: string) {
  return new Date(seconds * 1000).toLocaleString('ko-KR', {
    timeZone, year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

export function listPosition(button: HTMLButtonElement): ListPosition {
  return { button, top: window.scrollY };
}

export function restorePosition(saved: ListPosition | null) {
  const target = saved?.button.isConnected && !saved.button.disabled ? saved.button :
    document.querySelector<HTMLElement>('main');
  target?.focus({ preventScroll: true });
  window.scrollTo(0, saved?.top ?? 0);
}

// Keep both columns on desktop. A narrow screen shows one at a time.
export function useDetailView(initiallyOpen = false) {
  const [open, setOpen] = useState(initiallyOpen);
  const detail = useRef<HTMLDivElement>(null);
  const origin = useRef<ListPosition>(null);
  function show(button?: HTMLButtonElement, compose = false) {
    if (button) origin.current = listPosition(button);
    setOpen(true);
    requestAnimationFrame(() => {
      const panel = detail.current;
      if (!panel) return;
      const focus = compose ? panel.querySelector('textarea') ?? panel : panel;
      focus.focus({ preventScroll: true });
      const top = panel.getBoundingClientRect().top;
      if (top < 0 || top > window.innerHeight / 3) panel.scrollIntoView({ block: 'start' });
    });
  }
  function close() {
    setOpen(false);
    requestAnimationFrame(() => restorePosition(origin.current));
  }
  return { detail, show, close, open };
}

export function useList<T extends { id: string | number }>(load: (cursor: number) => Promise<Page<T>>) {
  const [items, setItems] = useState<T[]>([]);
  const [next, setNext] = useState<number | null>(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const lastCursor = useRef(0);
  const previousLoad = useRef(load);
  async function fetchPage(cursor = 0) {
    const request = ++sequence.current;
    setBusy(true);
    setError('');
    try {
      // Publish one complete snapshot so later pages' keyed editors stay mounted.
      const batch: T[] = [];
      let offset = cursor;
      while (true) {
        const page = await load(offset);
        if (request !== sequence.current) return;
        batch.push(...page.items);
        if (page.next !== null && page.next <= lastCursor.current) {
          offset = page.next;
          continue;
        }
        lastCursor.current = offset;
        setNext(page.next);
        break;
      }
      setItems(previous => {
        const rows = cursor ? [...previous, ...batch] : batch;
        return [...new Map(rows.map(item => [item.id, item])).values()];
      });
    } catch (e) {
      if (request === sequence.current) setError(message(e));
    } finally {
      if (request === sequence.current) setBusy(false);
    }
  }
  useEffect(() => {
    // An Activity reconnects on return from a meeting. Refresh all pages the user had loaded.
    if (previousLoad.current !== load) lastCursor.current = 0;
    previousLoad.current = load;
    const refresh = () => void fetchPage();
    refresh();
    window.addEventListener('online', refresh);
    return () => {
      window.removeEventListener('online', refresh);
      sequence.current++;
    };
  }, [load]);
  return { items, busy, failed: !!error, refresh: fetchPage, empty: !busy && !error && !items.length,
    tail: busy ? <p role="status">불러오는 중…</p> : error ?
      <div role="alert">{error} <button onClick={() => fetchPage()}>다시 시도</button></div>
      : next !== null && <button onClick={() => fetchPage(next)}>더 불러오기</button> };
}
