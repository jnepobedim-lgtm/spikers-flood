import {
    buildMessage, buildGuide, applyReaction, applyVote, newMatch, applyMove,
    newInviteCode, normalizeInvite, cleanHubName,
    PUBLIC_CODE, PUBLIC_NAME, READER_ACTIONS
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

// Хаб по коду приглашения; без верного кода доступа к данным нет
async function findHub(db, invite) {
    const code = normalizeInvite(invite);
    if (code === PUBLIC_CODE) return { code, name: PUBLIC_NAME, admin_id: null }; // записи в таблице не нужно
    const hub = await db.prepare('SELECT code, name, admin_id FROM hubs WHERE code = ?')
        .bind(code).first();
    if (!hub) throw new HttpError(404, 'Хаб с таким кодом приглашения не найден');
    return hub;
}

const MIN_ADMIN_CODE = 8;

// Права админа канала: код хранится только в секрете PUBLIC_ADMIN_CODE на Cloudflare
async function checkAdminCode(request, env) {
    const sent = request.headers.get('X-Admin-Code');
    if (!sent) return false;
    const secret = String(env.PUBLIC_ADMIN_CODE || '').trim();
    if (secret.length < MIN_ADMIN_CODE) return false;
    // сравниваются хеши, чтобы время ответа не выдавало код
    return (await publicId(sent)) === (await publicId(encodeURIComponent(secret)));
}

const insert = (db, hub, kind, item) =>
    db.prepare('INSERT INTO items (id, hub, kind, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(item.id, hub, kind, JSON.stringify(item), item.createdAt, Date.now())
        .run();

// Изменение записи с защитой от одновременных правок (оптимистичная блокировка)
async function modify(db, hub, id, kind, change) {
    for (let attempt = 0; attempt < 5; attempt++) {
        const row = await db.prepare('SELECT data, version FROM items WHERE id = ? AND hub = ? AND kind = ?')
            .bind(id, hub, kind).first();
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

async function handleAction(db, hub, { action, payload = {}, author }) {
    const pvpId = `pvp:${hub}`; // в каждом хабе одна активная дуэль
    if (action === 'message') {
        await insert(db, hub, 'message', buildMessage(payload, author));
    } else if (action === 'guide') {
        await insert(db, hub, 'guide', buildGuide(payload, author));
    } else if (action === 'react') {
        await modify(db, hub, String(payload.id), 'message', m => { applyReaction(m, payload.emoji, author.id); });
    } else if (action === 'vote') {
        await modify(db, hub, String(payload.id), 'message', m => { applyVote(m, payload.option, author.id); });
    } else if (action === 'pvp_start') {
        const match = newMatch(payload.vsBot, author);
        await db.prepare(
            `INSERT INTO items (id, hub, kind, data, created_at, updated_at) VALUES (?1, ?2, 'pvp', ?3, ?4, ?4)
             ON CONFLICT(id) DO UPDATE SET data = ?3, updated_at = ?4, version = version + 1`
        ).bind(pvpId, hub, JSON.stringify(match), Date.now()).run();
    } else if (action === 'pvp_move') {
        const announce = await modify(db, hub, pvpId, 'pvp', m => applyMove(m, payload.cell, author));
        if (announce) await insert(db, hub, 'message', buildMessage({ type: 'system', text: announce }, author));
    } else {
        throw new HttpError(400, 'Неизвестное действие');
    }
}

async function getState(db, hub, since) {
    const now = Date.now();
    // запас 5 секунд, чтобы не потерять записи, сделанные во время предыдущего запроса
    const from = since > 0 ? since - 5000 : 0;
    const select = (kind, limit) =>
        db.prepare('SELECT data FROM items WHERE hub = ? AND kind = ? AND updated_at > ? ORDER BY created_at DESC LIMIT ?')
            .bind(hub, kind, from, limit);
    const [messages, guides, pvp, members] = await db.batch([
        select('message', 100),
        select('guide', 100),
        select('pvp', 1),
        db.prepare('SELECT id, nickname FROM members WHERE hub = ? AND last_seen > ? ORDER BY nickname LIMIT 200')
            .bind(hub, now - 120000)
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
        return json({ db: Boolean(env.DB) });
    }
    if (!env.DB) throw new HttpError(503, 'База данных не подключена');

    if (pathname === '/api/hubs' && request.method === 'POST') {
        const { name, author } = await readBody(request);
        const code = newInviteCode();
        await env.DB.prepare('INSERT INTO hubs (code, name, admin_id, created_at) VALUES (?, ?, ?, ?)')
            .bind(code, cleanHubName(name), author.id, Date.now()).run();
        return json({ code });
    }
    if (pathname === '/api/state' && request.method === 'GET') {
        const hub = await findHub(env.DB, decodeURIComponent(request.headers.get('X-Invite') || ''));
        const state = await getState(env.DB, hub.code, Number(url.searchParams.get('since')) || 0);
        if (hub.code === PUBLIC_CODE) {
            // подписчики канала не видят друг друга, только их число
            const row = await env.DB.prepare('SELECT COUNT(*) AS total FROM members WHERE hub = ? AND last_seen > ?')
                .bind(hub.code, Date.now() - 120000).first();
            state.online = row.total;
            state.members = [];
        }
        return json(state);
    }
    if (pathname === '/api/presence' && request.method === 'POST') {
        const { invite, author } = await readBody(request);
        const hub = await findHub(env.DB, invite);
        await env.DB.prepare(
            `INSERT INTO members (hub, id, nickname, last_seen) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(hub, id) DO UPDATE SET nickname = ?3, last_seen = ?4`
        ).bind(hub.code, author.id, author.nickname, Date.now()).run();
        const isAdmin = hub.code === PUBLIC_CODE
            ? await checkAdminCode(request, env)
            : hub.admin_id === author.id;
        return json({ id: author.id, hubName: hub.name, isAdmin });
    }
    if (pathname === '/api/action' && request.method === 'POST') {
        const body = await readBody(request);
        const hub = await findHub(env.DB, body.invite);
        if (hub.code === PUBLIC_CODE) {
            if (!READER_ACTIONS.includes(body.action) && !(await checkAdminCode(request, env))) {
                throw new HttpError(403, 'Писать в канал могут только админы');
            }
            body.author.nickname = PUBLIC_NAME; // посты идут от имени канала
        }
        await handleAction(env.DB, hub.code, body);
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
