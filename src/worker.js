import {
    buildMessage, buildGuide, applyReaction, applyVote, newMatch, applyMove
} from '../public/shared.js';

const MAX_BODY_CHARS = 1_600_000;

const json = (data, status = 200) =>
    Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

async function publicId(token) {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    return [...new Uint8Array(hash)].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function readBody(request) {
    const text = await request.text();
    if (text.length > MAX_BODY_CHARS) throw new HttpError(413, 'Файл слишком большой');
    let body;
    try {
        body = JSON.parse(text);
    } catch {
        throw new HttpError(400, 'Некорректный запрос');
    }
    const token = String(body?.token ?? '');
    const nickname = String(body?.nickname ?? '').trim().slice(0, 24);
    if (token.length < 16 || token.length > 64 || !nickname) throw new HttpError(400, 'Нужен никнейм');
    return { ...body, author: { id: await publicId(token), nickname } };
}

const insert = (db, kind, item) =>
    db.prepare('INSERT INTO items (id, kind, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .bind(item.id, kind, JSON.stringify(item), item.createdAt, Date.now())
        .run();

// Изменение записи с защитой от одновременных правок (оптимистичная блокировка)
async function modify(db, id, kind, change) {
    for (let attempt = 0; attempt < 5; attempt++) {
        const row = await db.prepare('SELECT data, version FROM items WHERE id = ? AND kind = ?')
            .bind(id, kind).first();
        if (!row) throw new HttpError(404, 'Запись не найдена');
        const item = JSON.parse(row.data);
        const extra = change(item);
        const result = await db.prepare(
            'UPDATE items SET data = ?, updated_at = ?, version = version + 1 WHERE id = ? AND version = ?'
        ).bind(JSON.stringify(item), Date.now(), id, row.version).run();
        if (result.meta.changes === 1) return extra;
    }
    throw new HttpError(409, 'Слишком много одновременных действий, повторите');
}

async function handleAction(db, { action, payload = {}, author }) {
    if (action === 'message') {
        await insert(db, 'message', buildMessage(payload, author));
    } else if (action === 'guide') {
        await insert(db, 'guide', buildGuide(payload, author));
    } else if (action === 'react') {
        await modify(db, String(payload.id), 'message', m => { applyReaction(m, payload.emoji, author.id); });
    } else if (action === 'vote') {
        await modify(db, String(payload.id), 'message', m => { applyVote(m, payload.option, author.id); });
    } else if (action === 'pvp_start') {
        // в хабе одна активная дуэль, она хранится в строке с id = 'pvp'
        const match = newMatch(payload.vsBot, author);
        const now = Date.now();
        await db.prepare(
            `INSERT INTO items (id, kind, data, created_at, updated_at) VALUES ('pvp', 'pvp', ?1, ?2, ?2)
             ON CONFLICT(id) DO UPDATE SET data = ?1, updated_at = ?2, version = version + 1`
        ).bind(JSON.stringify(match), now).run();
    } else if (action === 'pvp_move') {
        const announce = await modify(db, 'pvp', 'pvp', m => applyMove(m, payload.cell, author));
        if (announce) await insert(db, 'message', buildMessage({ type: 'system', text: announce }, author));
    } else {
        throw new HttpError(400, 'Неизвестное действие');
    }
}

async function getState(db, since) {
    const now = Date.now();
    // запас 5 секунд, чтобы не потерять записи, сделанные во время предыдущего запроса
    const from = since > 0 ? since - 5000 : 0;
    const select = (kind, limit) =>
        db.prepare('SELECT data FROM items WHERE kind = ? AND updated_at > ? ORDER BY created_at DESC LIMIT ?')
            .bind(kind, from, limit);
    const [messages, guides, pvp, members] = await db.batch([
        select('message', 100),
        select('guide', 100),
        select('pvp', 1),
        db.prepare('SELECT id, nickname FROM members WHERE last_seen > ? ORDER BY nickname LIMIT 200')
            .bind(now - 120000)
    ]);
    const parse = r => r.results.map(row => JSON.parse(row.data));
    return {
        now,
        messages: parse(messages),
        guides: parse(guides),
        pvp: parse(pvp)[0], // undefined = без изменений
        members: members.results
    };
}

async function route(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === '/api/config' && request.method === 'GET') {
        return json({ db: Boolean(env.DB), codeRequired: Boolean(env.HUB_CODE) });
    }
    if (!env.DB) throw new HttpError(503, 'База данных не подключена');
    if (env.HUB_CODE && request.headers.get('X-Hub-Code') !== encodeURIComponent(env.HUB_CODE)) {
        throw new HttpError(401, 'Неверный код доступа. Нажмите «Войти» и введите его снова.');
    }

    if (pathname === '/api/state' && request.method === 'GET') {
        return json(await getState(env.DB, Number(url.searchParams.get('since')) || 0));
    }
    if (pathname === '/api/presence' && request.method === 'POST') {
        const { author } = await readBody(request);
        await env.DB.prepare(
            `INSERT INTO members (id, nickname, last_seen) VALUES (?1, ?2, ?3)
             ON CONFLICT(id) DO UPDATE SET nickname = ?2, last_seen = ?3`
        ).bind(author.id, author.nickname, Date.now()).run();
        return json({ id: author.id });
    }
    if (pathname === '/api/action' && request.method === 'POST') {
        await handleAction(env.DB, await readBody(request));
        return json({ ok: true });
    }
    throw new HttpError(404, 'Не найдено');
}

export default {
    async fetch(request, env) {
        if (!new URL(request.url).pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
        try {
            return await route(request, env);
        } catch (err) {
            if (err instanceof HttpError) return json({ error: err.message }, err.status);
            // ошибки проверки из shared.js — обычные Error; всё прочее прячем
            if (err.constructor === Error && !/D1_|SQLITE/i.test(err.message)) return json({ error: err.message }, 400);
            console.error(err);
            return json({ error: 'Ошибка сервера' }, 500);
        }
    }
};
          
