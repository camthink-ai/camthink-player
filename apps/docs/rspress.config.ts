import { fileURLToPath } from 'node:url';
import { defineConfig } from '@rspress/core';

export default defineConfig({
  root: 'docs',
  globalStyles: fileURLToPath(new URL('./styles.css', import.meta.url)),
  logo: { light: '/player-logo.svg', dark: '/player-logo-dark.svg' },
  icon: '/player-logo.svg',
  title: 'Camthink Player',
  description: 'Camthink Player documentation',
  lang: 'zh',
  locales: [
    { lang: 'zh', label: '简体中文', title: 'Camthink Player', description: 'Camthink Player 播放器文档' },
    { lang: 'en', label: 'English', title: 'Camthink Player', description: 'Camthink Player documentation' },
  ],
});

