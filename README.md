# Дитячий садок «Пінгві»

Сайт приватного дитячого садка «Пінгві» (Київ, Теремки, ЖК Park Land): лендинг і розділ «Новини».

Зроблено на [Astro](https://astro.build) + TypeScript. Публікується на GitHub Pages (pinhvi.com.ua) через GitHub Actions при кожному оновленні `main`.

```
npm ci
npm run dev      # локально: http://localhost:4321
npm run build    # перевірка типів і збірка в dist/
```

Без коду через [Pages CMS](https://app.pagescms.org) можна:

- міняти фото на сайті: дані в `public/data/photos.json`, файли в `public/assets/photos/`;
- додавати новини (зокрема з телефона): файли в `src/content/novyny/`, фото в `public/assets/novyny/`. Нова новина спершу чернетка; щоб вона з'явилась на сайті, вимкніть «Чернетка».

Нові фото автоматично стискає GitHub Action, після чого сайт перезбирається.
