import type { CapacitorConfig } from '@capacitor/cli';

export default {
  appId: 'app.shaller.mobile',
  appName: 'Shaller',
  webDir: 'dist',
  loggingBehavior: 'none',
  plugins: { SystemBars: { insetsHandling: 'native' } },
  android: { allowMixedContent: false, resolveServiceWorkerRequests: false },
} satisfies CapacitorConfig;
