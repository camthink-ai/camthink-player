import { fileURLToPath } from 'node:url';
import { defineConfig } from '@rspress/core';

export default defineConfig({
  root: 'content',
  base: process.env.DOCS_BASE || '/',
  globalStyles: fileURLToPath(new URL('./styles.css', import.meta.url)),
  logo: { light: '/player-logo.svg', dark: '/player-logo-dark.svg' },
  icon: '/player-logo.svg',
  title: 'Camthink Player SDK',
  description: 'Camthink Player SDK documentation',
  lang: 'zh',
  themeConfig: {
    socialLinks: [
      { icon: 'github', mode: 'link', content: 'https://github.com/camthink-ai/camthink-player' },
    ],
  },
  locales: [
    { lang: 'zh', label: '简体中文', title: 'Camthink Player SDK', description: 'Camthink Player SDK 文档' },
    { lang: 'en', label: 'English', title: 'Camthink Player SDK', description: 'Camthink Player SDK documentation' },
  ],
});
