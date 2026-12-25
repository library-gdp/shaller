import { useEffect, useRef, useState } from 'react';
import { Copy } from 'lucide-react';
import type { Api } from './types.ts';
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

export function LinkCopy({ api, link, personal = false }: { api: Api; link: string; personal?: boolean }) {
  const action = useAction();
  return <div className="stack">
    {personal && <p>이 링크를 가진 사람은 내 계정을 사용할 수 있어요. 지금 복사해서 안전한 곳에 보관하세요.</p>}
    <input readOnly value={link} aria-label={personal ? '개인 링크' : '초대 링크'} onFocus={e => e.target.select()} />
    <button type="button" disabled={action.busy} onClick={() => action.run(() => api.copy(link), '복사했어요.')}>
      <Copy size={17}/>{personal ? '개인 링크' : '초대 링크'} 복사
    </button>
    {action.status}
  </div>;
}

export function date(seconds: number, timeZone: string) {
  return new Date(seconds * 1000).toLocaleString('ko-KR', {
    timeZone, year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

export function useList<T extends { id: string | number }>(load: (cursor: number) => Promise<Page<T>>) {
  const [items, setItems] = useState<T[]>([]);
  const [next, setNext] = useState<number | null>(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const lastCursor = useRef(0);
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
    lastCursor.current = 0;
    const refresh = () => void fetchPage();
    refresh();
    window.addEventListener('online', refresh);
    return () => {
      window.removeEventListener('online', refresh);
      sequence.current++;
    };
  }, [load]);
  return { items, refresh: fetchPage, empty: !busy && !error && !items.length,
    tail: busy ? <p role="status">불러오는 중…</p> : error ?
      <div role="alert">{error} <button onClick={() => fetchPage()}>다시 시도</button></div>
      : next !== null && <button onClick={() => fetchPage(next)}>더 불러오기</button> };
}
