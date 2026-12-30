import type { Account } from '../contracts/responses.ts';

export type { Account, Member, Schedule, Study } from '../contracts/responses.ts';

export type ListPosition = { button: HTMLButtonElement; top: number };
export type MeetingTarget = 'records' | 'response' | 'talks' | { speaker: number };

export type Api = {
  get<T>(path: string): Promise<T>;
  send<T>(method: string, path: string, body?: object | FormData, version?: number, onProgress?: (percent: number) => void): Promise<T>;
  download(path: string, name: string): Promise<void>;
  open(url: string): Promise<void>;
  share?(url: string): Promise<void>;
  copy(text: string): Promise<void>;
};
export type ScreenProps = Account & {
  page: 'current' | 'meeting' | 'members' | 'history';
  id?: number;
  go(page: ScreenProps['page'], id?: number, from?: ListPosition, target?: MeetingTarget): void;
  target?: MeetingTarget;
  onClosed?(round: { id: number; round_no: number }): void;
  back?: { label: string; returnToList(): void };
  api: Api;
  refresh(): void;
};
