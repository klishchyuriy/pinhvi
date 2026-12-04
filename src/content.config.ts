import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';
import { newsSlug } from './lib/news-files.mjs';

/**
 * «Новини»: Markdown-файли в src/content/novyny/, їх створює Pages CMS (див. .pages.yml).
 * id запису — адреса сторінки латиницею (/novyny/<id>/), зроблена з імені файлу.
 */
const novyny = defineCollection({
  loader: glob({ pattern: '**/*.{md,markdown}', base: './src/content/novyny', generateId: ({ entry }) => newsSlug(entry) }),
  schema: z.object({
    title: z.string().min(1),
    date: z.coerce.date(),
    /** Шлях від кореня сайту, напр. /assets/novyny/foto.jpg */
    cover: z.string().optional().nullable(),
    coverAlt: z.string().optional().nullable(),
    /** Короткий опис для пошуковиків і соцмереж; немає — береться початок тексту */
    description: z.string().optional().nullable(),
    /** Чернетка: сторінку не збираємо, у списку й sitemap її немає (видно лише в npm run dev) */
    draft: z.boolean().default(false),
  }),
});

export const collections = { novyny };
