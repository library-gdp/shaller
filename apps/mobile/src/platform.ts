import { registerPlugin, type Plugin } from '@capacitor/core';
import type { Platform } from '../../../packages/ui/platform.ts';

interface Device extends Plugin {
  origin(): Promise<{ value: string }>;
  read(): Promise<{ value?: string }>;
  write(options: { value: string | null }): Promise<void>;
  push(): Promise<{ enabled: boolean }>;
  save(options: { name: string; content: string }): Promise<void>;
  open(options: { url: string }): Promise<void>;
  share(options: { url: string }): Promise<void>;
  copy(options: { text: string }): Promise<void>;
}

const device = registerPlugin<Device>('Device');

function listen(event: string, cb: (value: string) => void) {
  const listener = device.addListener(event, ({ value }) => cb(value));
  return () => { void listener.then(handle => handle.remove()); };
}

export async function android(): Promise<Platform> {
  const { value: origin } = await device.origin();
  return {
    origin,
    readToken: async () => (await device.read()).value ?? null,
    writeToken: value => device.write({ value }),
    onLink: cb => listen('link', cb),
    onPush: cb => listen('inbox', cb),
    onDevice: cb => listen('device', cb),
    requestPush: async () => (await device.push()).enabled,
    download: async (blob, name) => {
      const content = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(new Error('자료를 읽지 못했습니다.'));
        reader.readAsDataURL(blob);
      });
      await device.save({ name, content });
    },
    open: url => device.open({ url }),
    share: url => device.share({ url }),
    copy: text => device.copy({ text }),
  };
}
