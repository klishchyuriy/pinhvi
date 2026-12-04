// @ts-check
/**
 * Спільне для astro.config.mjs і сторінок: адреса новини з імені файлу і перелік
 * опублікованих новин без astro:content (конфіг Astro не має доступу до колекцій).
 */
import { readdirSync, readFileSync } from 'node:fs';

export const NEWS_DIR = new URL('../content/novyny/', import.meta.url);

// Транслітерація за постановою КМУ № 55 (2010). Pages CMS називає файл за заголовком
// кирилицею (й і ї він перетворює на и та і), а адреса сторінки має бути латиницею.
/** @type {Record<string, string>} */
const MAP = { а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'ie', ж: 'zh', з: 'z', и: 'y', і: 'i', ї: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ь: '', ю: 'iu', я: 'ia', ы: 'y', э: 'e', ё: 'io', ъ: '' };
/** На початку слова */
/** @type {Record<string, string>} */
const FIRST = { є: 'ye', ї: 'yi', й: 'y', ю: 'yu', я: 'ya' };

/** @param {string} s */
export function slugify(s) {
  const lower = s.toLowerCase();
  let out = '';
  for (let i = 0; i < lower.length; i++) {
    const ch = lower[i];
    if (ch === 'з' && lower[i + 1] === 'г') { out += 'zgh'; i++; continue; } // «зг» → «zgh», щоб не читалось як «ж»
    const atStart = i === 0 || !/\p{L}/u.test(lower[i - 1]);
    out += (atStart && FIRST[ch]) || (ch in MAP ? MAP[ch] : ch);
  }
  return out
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Ім'я файлу (без .md) → частина адреси після /novyny/ */
export const newsSlug = (/** @type {string} */ id) => slugify(id.replace(/\.(md|markdown)$/i, ''));

/**
 * Опубліковані (не чернетки) новини: slug і дата. Розбираємо лише два рядки frontmatter.
 * @returns {{ slug: string, date: string }[]}
 */
export function publishedNews() {
  let files = [];
  try { files = readdirSync(NEWS_DIR).filter((f) => /\.(md|markdown)$/i.test(f)); } catch { return []; }
  return files.flatMap((f) => {
    const fm = readFileSync(new URL(f, NEWS_DIR), 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/);
    const head = fm ? fm[1] : '';
    if (/^draft:\s*true\s*$/m.test(head)) return [];
    const date = (head.match(/^date:\s*['"]?([0-9]{4}-[0-9]{2}-[0-9]{2})/m) || [])[1] || '';
    return [{ slug: newsSlug(f), date }];
  });
}
