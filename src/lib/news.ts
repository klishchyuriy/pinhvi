import { getCollection, type CollectionEntry } from 'astro:content';

export type News = CollectionEntry<'novyny'>;

/** Новини від нових до старих. Чернетки — лише в режимі розробки (npm run dev). */
export async function getNews(): Promise<News[]> {
  const all = await getCollection('novyny', ({ data }) => import.meta.env.DEV || !data.draft);
  return all.sort((a, b) => b.data.date.getTime() - a.data.date.getTime());
}

const fmt = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Kyiv' });
export const formatDate = (d: Date) => fmt.format(d);
export const isoDate = (d: Date) => d.toISOString().slice(0, 10);

/** Опис для meta/OG: поле description або перший абзац тексту без Markdown, до ~160 символів */
export function summary(entry: News): string {
  if (entry.data.description) return entry.data.description;
  const text = (entry.body || '')
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[#>*_`~]/g, '').replace(/\s+/g, ' ').trim())
    .find((p) => p.length > 0) || entry.data.title;
  return text.length > 160 ? text.slice(0, 157).replace(/\s+\S*$/, '') + '…' : text;
}
