// Общая логика для браузера (локальный режим) и Cloudflare Worker (режим с БД).

export const CHANNELS = ['general', 'tactics', 'media'];
export const REACTIONS = ['🔥', '😂', '❤️', '💀', '🏐', '👍'];
export const GUIDE_CATEGORIES = ['Механика и Тайминг', 'Персонажи и Билды', 'Тактика команды'];
export const MAX_MEDIA_CHARS = 1_500_000; // строка в D1 не может быть больше 2 МБ

const clip = (value, max) => String(value ?? '').trim().slice(0, max);

export function randomHex(bytes = 16) {
    return [...crypto.getRandomValues(new Uint8Array(bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function newId(prefix) {
    return `${prefix}_${randomHex()}`;
}

// Один публичный канал для всех. Приглашения имеют вид SPIKE-..., поэтому коды не пересекаются.
export const PUBLIC_CODE = 'PUBLIC';
export const PUBLIC_NAME = '📢 Spikers Flood';
// Что в канале может делать подписчик без прав админа
export const READER_ACTIONS = ['react', 'vote'];

export function newInviteCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 символа, без похожих 0/O и 1/I
    return 'SPIKE-' + [...crypto.getRandomValues(new Uint8Array(8))].map(b => chars[b % 32]).join('');
}

export function normalizeInvite(value) {
    return String(value ?? '').trim().toUpperCase().slice(0, 20);
}

export function cleanHubName(value) {
    return requireValue(clip(value, 32), 'Введите название хаба');
}

function requireValue(value, message) {
    if (!value) throw new Error(message);
    return value;
}

function cleanMediaUrl(url, kinds) {
    const s = String(url ?? '');
    requireValue(s.length <= MAX_MEDIA_CHARS, 'Файл слишком большой');
    if (/^https?:\/\/[^\s"'<>]+$/i.test(s)) return s;
    const m = /^data:(image|video|audio)\/[\w.+-]+(;[\w-]+=[\w.,"-]+)*;base64,[A-Za-z0-9+/=]+$/i.exec(s);
    requireValue(m && kinds.includes(m[1].toLowerCase()), 'Недопустимая ссылка или файл');
    return s;
}

// Пропускает только известные поля; author = { id, nickname }
export function buildMessage(input, author) {
    const type = input?.type;
    const msg = {
        id: newId('msg'),
        type,
        channel: CHANNELS.includes(input?.channel) ? input.channel : 'general',
        createdAt: Date.now(),
        authorId: author.id,
        nickname: author.nickname,
        reactions: {}
    };
    if (input?.replyTo) {
        msg.replyTo = { author: clip(input.replyTo.author, 24), snippet: clip(input.replyTo.snippet, 140) };
    }
    if (type === 'text') {
        msg.text = requireValue(clip(input.text, 4000), 'Пустое сообщение');
    } else if (type === 'system') {
        msg.channel = 'general';
        msg.text = requireValue(clip(input.text, 600), 'Пустое сообщение');
    } else if (type === 'sticker') {
        msg.sticker = requireValue(clip(input.sticker, 40), 'Пустой стикер');
    } else if (type === 'image' || type === 'video') {
        msg.mediaUrl = cleanMediaUrl(input.mediaUrl, [type]);
        msg.caption = clip(input.caption, 120);
    } else if (type === 'voice') {
        msg.audioSrc = cleanMediaUrl(input.audioSrc, ['audio', 'video']);
        msg.duration = Math.min(30, Math.max(1, Number(input.duration) || 1));
    } else if (type === 'poll') {
        msg.question = requireValue(clip(input.question, 100), 'Нет вопроса');
        msg.options = (Array.isArray(input.options) ? input.options : [])
            .map(o => clip(o?.label, 50)).filter(Boolean).slice(0, 4)
            .map(label => ({ label, votes: [] }));
        requireValue(msg.options.length >= 2, 'Нужно минимум два варианта');
    } else {
        throw new Error('Неизвестный тип сообщения');
    }
    return msg;
}

export function buildGuide(input, author) {
    return {
        id: newId('g'),
        createdAt: Date.now(),
        title: requireValue(clip(input?.title, 75), 'Нет заголовка'),
        category: GUIDE_CATEGORIES.includes(input?.category) ? input.category : GUIDE_CATEGORIES[0],
        body: requireValue(clip(input?.body, 650), 'Нет текста'),
        author: author.nickname
    };
}

export function applyReaction(msg, emoji, userId) {
    requireValue(REACTIONS.includes(emoji), 'Неизвестная реакция');
    msg.reactions ||= {};
    const voters = msg.reactions[emoji] || [];
    msg.reactions[emoji] = voters.includes(userId)
        ? voters.filter(id => id !== userId)
        : [...voters, userId];
    return msg;
}

export function applyVote(msg, optionIndex, userId) {
    requireValue(msg.type === 'poll' && msg.options[optionIndex], 'Опрос не найден');
    const already = msg.options[optionIndex].votes.includes(userId);
    msg.options.forEach((option, i) => {
        option.votes = option.votes.filter(id => id !== userId);
        if (i === optionIndex && !already) option.votes.push(userId);
    });
    return msg;
}

export function newMatch(vsBot, author) {
    return {
        id: newId('pvp'),
        board: Array(9).fill(''),
        turn: 'X',
        vsBot: Boolean(vsBot),
        playerX: { id: author.id, name: author.nickname },
        playerO: vsBot ? { id: 'bot', name: 'Бот Хаба' } : null,
        winner: null
    };
}

export function evaluateWinner3x3(b) {
    const lines = [
        [0, 1, 2], [3, 4, 5], [6, 7, 8],
        [0, 3, 6], [1, 4, 7], [2, 5, 8],
        [0, 4, 8], [2, 4, 6]
    ];
    for (const [a, c, d] of lines) {
        if (b[a] && b[a] === b[c] && b[a] === b[d]) return b[a];
    }
    return b.includes('') ? null : 'draw';
}

// Возвращает текст объявления в чат, если партия только что закончилась.
export function applyMove(m, idx, author) {
    requireValue(Number.isInteger(idx) && m.board[idx] === '' && !m.winner, 'Ход недоступен');
    if (m.turn === 'X') {
        requireValue(m.playerX.id === author.id, 'Сейчас не ваш ход');
    } else {
        if (!m.playerO) {
            requireValue(m.playerX.id !== author.id, 'Ждём соперника');
            m.playerO = { id: author.id, name: author.nickname };
        }
        requireValue(m.playerO.id === author.id, 'Сейчас не ваш ход');
    }

    m.board[idx] = m.turn;
    m.winner = evaluateWinner3x3(m.board);
    m.turn = m.turn === 'X' ? 'O' : 'X';

    if (!m.winner && m.vsBot) {
        const free = m.board.map((v, i) => (v === '' ? i : null)).filter(v => v !== null);
        m.board[free[Math.floor(Math.random() * free.length)]] = 'O';
        m.winner = evaluateWinner3x3(m.board);
        m.turn = 'X';
    }

    if (!m.winner) return null;
    const nameO = m.playerO ? m.playerO.name : 'O';
    if (m.winner === 'draw') return `⚔️ Дуэль 3×3 между **${m.playerX.name}** и **${nameO}** завершилась ничьёй!`;
    return `🏆 **${m.winner === 'X' ? m.playerX.name : nameO}** победил в дуэли 3×3!`;
}
