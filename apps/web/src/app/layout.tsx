import type { ReactNode } from 'react';
import '../../../../packages/ui/base.css';
import '../../../../packages/ui/activity.css';

export const metadata = { title: 'Shaller · 스터디' };

const boot = `
if (location.hash) {
  window.shallerLink = location.href;
  history.replaceState(history.state, '', location.pathname);
}
try { document.documentElement.dataset.theme = localStorage.getItem('theme') || 'light' } catch {}
`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="ko" suppressHydrationWarning>
    <head><script dangerouslySetInnerHTML={{ __html: boot }} /></head>
    <body>{children}</body>
  </html>;
}
