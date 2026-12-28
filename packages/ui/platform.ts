export type Platform = {
  origin: string;
  readToken(): Promise<string | null>;
  writeToken(token: string | null): Promise<void>;
  onLink(cb: (url: string) => void): () => void;
  onPush(cb: (id: string) => void): () => void;
  onDevice(cb: (token: string) => void): () => void;
  requestPush(): Promise<boolean>;
  download(blob: Blob, name: string): Promise<void>;
  open(url: string): Promise<void>;
  share(url: string): Promise<void>;
  copy(text: string): Promise<void>;
};
