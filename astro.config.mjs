// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import { publishedNews } from './src/lib/news-files.mjs';

const SITE = 'https://pinhvi.com.ua';
const news = publishedNews();
const newsDates = new Map(news.map((n) => [`${SITE}/novyny/${n.slug}/`, n.date]));

export default defineConfig({
  site: SITE,
  trailingSlash: 'always',
  // Без стискання HTML: пробіли між inline-елементами впливають на верстку, як і в старому index.html
  compressHTML: false,
  build: {
    format: 'directory',
    // Глобальні стилі вбудовуємо в <style> у <head>, як було: без зайвого запиту, що блокує рендер
    inlineStylesheets: 'always',
  },
  // CSS не мінімізуємо: мінімізатор переписує @property, scroll-driven анімації та @supports,
  // а стилі мають лишитися такими, як у старому index.html
  vite: { build: { cssMinify: false } },
  integrations: [
    sitemap({
      // Поки немає опублікованих новин, порожня /novyny/ не потрапляє в sitemap (і має noindex)
      filter: (page) => news.length > 0 || page !== `${SITE}/novyny/`,
      serialize: (item) => {
        const date = newsDates.get(item.url);
        // Новина — дата з frontmatter; решта сторінок — дата збірки (як було в ручному sitemap.xml)
        item.lastmod = date || new Date().toISOString().slice(0, 10);
        return item;
      },
    }),
  ],
});
