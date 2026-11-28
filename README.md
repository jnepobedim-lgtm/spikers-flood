# 🏐 Spikers Flood

Чёрно-белый хаб: чат с ветками, фото, видео, голосовые, опросы, гайды и 4 мини-игры.

| Режим | Когда | Что видят участники |
|---|---|---|
| Локальный | база не подключена | данные только в своём браузере |
| Общий | подключена Cloudflare D1 | один чат на всех устройствах |

## Структура

```
public/            сайт (то, что открывается в браузере)
  index.html
  styles.css
  app.js
  shared.js        правила, общие для браузера и сервера
  _headers
src/worker.js      API для базы данных
migrations/        таблицы D1
wrangler.jsonc     настройки Cloudflare
```

## 1. Залить на GitHub

Создайте пустой репозиторий `spikers-flood` на github.com.

**Без терминала:** распакуйте архив, нажмите в репозитории *uploading an existing file*
и перетащите **содержимое** папки `spikers-flood`. `wrangler.jsonc` и `package.json`
должны лежать в корне репозитория. Скрытый файл `.gitignore` проверьте отдельно.

**Через терминал** (в папке проекта):

```bash
git init
git add .
git commit -m "Spikers Flood"
git branch -M main
git remote add origin https://github.com/ВАШ_ЛОГИН/spikers-flood.git
git push -u origin main
```

## 2. Подключить Cloudflare Workers

1. dash.cloudflare.com → **Workers & Pages** → **Create** → импорт репозитория с GitHub.
2. Имя проекта: `spikers-flood` (должно совпадать с `name` в `wrangler.jsonc`).
3. Build command: пусто. Deploy command: `npx wrangler deploy`.
4. **Deploy**. Сайт появится по адресу вида `https://spikers-flood.ВАШ-ПОДДОМЕН.workers.dev`.

Дальше каждый push в `main` обновляет сайт. Названия кнопок в панели Cloudflare могут отличаться.

## 3. Подключить базу данных D1 (чтобы чат был общим)

1. В панели Cloudflare: **Storage & Databases** → **D1** → **Create database**, имя `spikers-flood`.
2. Скопируйте **Database ID**.
3. Откройте вкладку **Console** этой базы, вставьте весь текст из
   `migrations/0001_init.sql` и выполните. Если консоль не принимает всё сразу,
   выполните команды по одной.
4. В GitHub отредактируйте `wrangler.jsonc`: поставьте запятую после строки `"observability"`,
   раскомментируйте блок `d1_databases`, вставьте свой ID. Сохраните (Commit).
5. Дождитесь деплоя и обновите сайт. Под заголовком должно быть **«Общий хаб»**.

То же через терминал:

```bash
npm install
npx wrangler login
npx wrangler d1 create spikers-flood   # ID вставить в wrangler.jsonc
npm run db:remote
npm run deploy
```

## 4. Код доступа (желательно)

Без кода писать в общий хаб может любой, кто знает ссылку.
Worker → **Settings** → **Variables and Secrets** → добавьте **Secret** `HUB_CODE`
(или `npx wrangler secret put HUB_CODE`). Не записывайте код в файлы репозитория.

## Локальный запуск

```bash
npm install
npm run db:local   # только если база уже прописана в wrangler.jsonc
npm run dev
```

`index.html` двойным кликом не заработает: нужен сервер (`npm run dev`).

## Ограничения

- Бесплатный тариф D1: 5 млн прочитанных и 100 тыс. записанных строк в день, до 500 МБ на базу.
- Чат обновляется раз в 6 секунд. Каждое обновление — это запрос к Worker;
  у бесплатного тарифа Workers есть дневной лимит запросов.
- Видеофайлом — до 1 МБ, больше только ссылкой. Для крупных файлов нужен R2.
- Сообщения не удаляются из интерфейса. Очистить всё: в консоли D1 `DELETE FROM items;`
- Никнеймы не защищены паролем: можно назваться чужим именем. Защиты от спама нет.
- Tailwind подключён через CDN. Это работает, но для нагруженного сайта лучше собрать CSS заранее.
