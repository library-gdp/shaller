import type { Platform } from './platform.ts';
import type { Api } from './types.ts';

const messages: Record<number, string> = {
  401: '접속이 만료됐어요. 다시 로그인해 주세요.',
  403: '권한이 없어요. 접속 상태를 확인해 주세요.',
  404: '대상을 찾을 수 없어요.',
  409: '다른 변경이 있어요. 최신 내용을 확인한 뒤 다시 시도해 주세요.',
  413: '파일이 너무 크거나 저장 공간이 부족해요.',
  422: '입력한 내용을 확인해 주세요.',
  429: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.',
  500: '서버에서 처리하지 못했어요. 잠시 후 다시 시도해 주세요.',
};
const details: Record<string, string> = {
  already_logged_in: '이미 로그인되어 있어요. 처음으로 돌아가 주세요.',
  invalid_link: '유효하지 않거나 만료된 링크예요. 새 링크를 요청해 주세요.',
  invalid_invite: '이 초대 링크로는 참여할 수 없어요. 스터디 운영자에게 새 초대 링크를 요청해 주세요.',
  copy_unavailable: '자동 복사가 안 돼요. 아래 링크를 직접 복사해 주세요.',
  invalid_credentials: 'ID 또는 비밀번호가 올바르지 않아요.',
  id_taken: '이미 사용 중인 ID예요. 기존 계정으로 로그인하거나 다른 ID를 입력하세요.',
};

export function failure(status: number, code = '') {
  return Object.assign(new Error(details[code] ?? messages[status] ?? '연결을 확인하고 다시 시도해 주세요.'), { status, code });
}

export function accessLink(url: string) {
  const match = /^#(invite|recovery)=([\w-]{43})$/.exec(new URL(url).hash);
  return match ? { kind: match[1], secret: match[2] } : null;
}

function upload(url: string, headers: Record<string, string>, data: FormData, progress: (n: number) => void) {
  return new Promise<Response>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', url);
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
    request.upload.onprogress = e => {
      if (e.lengthComputable) progress(Math.round(100 * e.loaded / e.total));
    };
    request.onload = () => resolve(new Response(request.responseText, { status: request.status }));
    request.onerror = request.ontimeout = () => reject(failure(0));
    request.timeout = 120000;
    request.send(data);
  });
}

export function client(platform?: Platform, member?: number, active = () => true, reset = () => {}): Api {
  const base = (platform?.origin ?? '') + '/api/v1/';
  const check = () => { if (!active()) throw failure(409, 'obsolete'); };
  async function call<T>(method: string, path: string, body?: object, version?: number,
                          progress?: (n: number) => void, binary = false): Promise<T> {
    check();
    const headers: Record<string, string> = {};
    if (member) headers['If-Member'] = String(member);
    if (version !== undefined) headers['If-Match'] = String(version);
    const options = { cache: 'no-store', credentials: platform ? 'omit' : 'same-origin', redirect: 'error' } as const;
    const form = body instanceof FormData;
    if (body && !form) headers['Content-Type'] = 'application/json';
    let response;
    try {
      if (navigator.onLine === false) throw failure(0, 'offline');
      if (platform) {
        headers['X-Platform'] = 'android';
        const token = await platform.readToken();
        if (token) headers.Authorization = 'Bearer ' + token;
      } else if (method !== 'GET') {
        const proof = await fetch(base + 'csrf', options);
        if (!proof.ok) throw failure(proof.status);
        headers['X-CSRF-Token'] = (await proof.json()).csrf;
      }
      check();
      response = form && progress
        ? await upload(base + path, headers, body, progress)
        : await fetch(base + path, { ...options, method, headers, body: form ? body : JSON.stringify(body) });
    } catch (error) {
      if (error instanceof Error && 'status' in error) throw error;
      throw failure(0);
    }
    check();
    if (!response.ok) {
      const { error } = await response.json().catch(() => ({}));
      check();
      if (member && (response.status === 401 || error === 'member_changed')) reset();
      throw failure(response.status, path === 'join' && error === 'invalid_link' ? 'invalid_invite' : error);
    }
    let value;
    try {
      value = response.status === 204 ? undefined : binary ? await response.blob() : await response.json();
    } catch {
      check();
      throw failure(0);
    }
    check();
    return value;
  }
  return {
    get: path => call('GET', path),
    send: call,
    async download(path, name) {
      const blob = await call<Blob>('GET', path, undefined, undefined, undefined, true);
      if (platform) return platform.download(blob, name);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    },
    async open(url) {
      check();
      if (new URL(url).protocol !== 'https:') throw failure(422);
      if (platform) return platform.open(url);
      window.open(url, '_blank', 'noopener,noreferrer');
    },
    share: platform ? platform.share : typeof navigator.share === 'function' ? async url => {
      check();
      try { await navigator.share({ url }); }
      catch (error) { if (!(error instanceof DOMException && error.name === 'AbortError')) throw error; }
    } : undefined,
    async copy(text) {
      check();
      if (platform) return platform.copy(text);
      await navigator.clipboard.writeText(text);
    },
  };
}
