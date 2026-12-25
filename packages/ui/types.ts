export type Schedule = {
  name: string;
  weekday: number;
  start_min: number;
  end_min: number;
  lead_min: number;
  minimum: number;
  enabled: boolean;
  n: number;
  m: number;
};
export type Study = Schedule & { id: number; admin_id: number; zone: string; version: number; rule_epoch: number };
export type Member = { id: number; nickname: string; study_id: number; version: number; status: 'active' | 'expelled' | 'left' };
export type Account = { study: Study; me: Member; admin: boolean };
export type Api = {
  get<T>(path: string): Promise<T>;
  send<T>(method: string, path: string, body?: object | FormData, version?: number, onProgress?: (percent: number) => void): Promise<T>;
  download(path: string, name: string): Promise<void>;
  open(url: string): Promise<void>;
  copy(text: string): Promise<void>;
};
export type ScreenProps = Account & {
  page: 'current' | 'meeting' | 'members' | 'history';
  id?: number;
  go(page: ScreenProps['page'], id?: number): void;
  api: Api;
  refresh(): void;
  onSelfReissue(version: number): Promise<void>;
};
