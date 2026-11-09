import { defineConfig } from '@rspress/core';

export default defineConfig({
  root: 'docs',
  logo: { light: '/player-logo.svg', dark: '/player-logo-dark.svg' },
  icon: '/player-logo.svg',
  title: 'CK Player',
  description: 'CK Player documentation',
  lang: 'zh',
  locales: [
    { lang: 'zh', label: '简体中文', title: 'CK Player', description: 'CK Player 播放器文档' },
    { lang: 'en', label: 'English', title: 'CK Player', description: 'CK Player documentation' },
  ],
});

