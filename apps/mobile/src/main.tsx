import { createRoot } from 'react-dom/client';
import App from '../../../packages/ui/App.tsx';
import '../../../packages/ui/base.css';
import '../../../packages/ui/activity.css';
import { android } from './platform.ts';

const theme = localStorage.getItem("theme");
if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;

const root = createRoot(document.getElementById('root')!);
android().then(platform => root.render(<App platform={platform} />))
  .catch(() => root.render(<p role="alert">앱을 시작할 수 없습니다. 다시 실행해 주세요.</p>));
