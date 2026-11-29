import {
    CHANNELS, REACTIONS, MAX_MEDIA_CHARS,
    buildMessage, buildGuide, applyReaction, applyVote, newMatch, applyMove,
    randomHex, newInviteCode, normalizeInvite, cleanHubName, PUBLIC_CODE
} from './shared.js';
import {
    notifyEnabled, toggleNotifications, resetNotifications, markRead, checkNewMessages
} from './notify.js';

// ==================== БАЗОВЫЕ ДАННЫЕ ХАБА ====================
const STORAGE_KEY = 'spikers_flood_v2';
const CHANNEL_LABELS = { general: '#общий-флуд', tactics: '#тактика-и-билды', media: '#медиа-архив' };
const POLL_MS = 6000;       // опрос сервера
const HIDDEN_POLL_MS = 18000; // опрос свёрнутой вкладки
const PRESENCE_MS = 30000;  // отметка «в сети»
const MAX_VIDEO_BYTES = 1024 * 1024;

const DEFAULT_GUIDES = [
    {
        id: 'g_1',
        title: 'Тайминг прыжка и заряженного спайка',
        category: 'Механика и Тайминг',
        author: 'Капитан Корта',
        body: 'Начинай разбег чуть раньше пика передачи связующего и наноси удар в верхней точке прыжка, чтобы разогнать мяч на максимум.'
    },
    {
        id: 'g_2',
        title: 'Распределение очков: Атака, Прыжок и Защита',
        category: 'Персонажи и Билды',
        author: 'Доигровщик',
        body: 'Основной упор делай на атаку и высоту прыжка для пробития блока, но оставляй запас скорости для быстрого возврата на приём.'
    },
    {
        id: 'g_3',
        title: 'Тактика приёма и мощной подачи',
        category: 'Тактика команды',
        author: 'Либеро',
        body: 'При приёме силовых подач держи стойку ниже и старайся направлять мяч в центр площадки к связующему, а не в край сетки.'
    },
    {
        id: 'g_4',
        title: 'Командная синергия и темп игры',
        category: 'Тактика команды',
        author: 'Связующий',
        body: 'Чередуй быстрый первый темп с откидкой в глубину корта — так блок соперника не сможет угадать направление атаки.'
    }
];

const QUIZ_BANK = [
    { q: 'Какое правило волейбола позволяет команде сделать максимум 3 касания до удара через сетку?', opts: ['Правило трёх касаний (блок не в счёт)', 'Правило пяти касаний', 'Правило одного удара'], ans: 0 },
    { q: 'Что даёт удар в высшей точке прыжка (спайк) по сравнению с ударом на спуске?', opts: ['Более крутой угол вниз и высокую скорость', 'Остановку мяча на сетке', 'Автоматическое очко без розыгрыша'], ans: 0 },
    { q: 'Какова основная задача либеро в защите?', opts: ['Приём сложных атак и игра в задней линии', 'Атакующий удар из-за 3-метровой линии', 'Блокирование на сетке в первой зоне'], ans: 0 }
];

const TRUTHS_BANK = [
    'Какой твой любимый момент в волейболе или в Spikers Flood?',
    'Сколько попыток тебе нужно, чтобы поймать идеальный тайминг спайка?',
    'Кто из участников хаба самый опасный соперник в PvP 3×3?'
];

const DARES_BANK = [
    'Запиши голосовое сообщение в хаб и передай привет команде!',
    'Сделай серию минимум из 3 идеальных ударов подряд в игре «Спайк».',
    'Создай опрос в чате и проверь мнение участников.'
];

// ==================== СОСТОЯНИЕ ПРИЛОЖЕНИЯ ====================
// Хранилище может быть недоступно (приватный режим, предпросмотр файла) — тогда держим в памяти
const memory = new Map();
const store = {
    get(key) {
        try { return localStorage.getItem(key) ?? memory.get(key) ?? null; } catch { return memory.get(key) ?? null; }
    },
    set(key, value) {
        memory.set(key, value);
        try { localStorage.setItem(key, value); } catch { /* останется в памяти */ }
    }
};

// token — секрет этого браузера; сервер превращает его в публичный id участника
function readToken() {
    let token = store.get('spikers_token');
    if (!token) {
        token = randomHex();
        store.set('spikers_token', token);
    }
    return token;
}

const appState = {
    token: readToken(),
    user: null,           // { id, nickname }
    hub: null,            // { code, name, isAdmin }
    remote: false,        // true — подключена база данных на сервере
    since: 0,
    channel: 'general',
    replyTarget: null,
    messages: [],
    members: [],
    guides: [],
    pvp: null,
    spikeStreak: 0,
    spikeBest: 0,
    quizIndex: 0,
    quizScore: 0,
    quizLocked: false,
    voice: null
};

const $ = (id) => document.getElementById(id);

function buildMemberBadgeSvg(nickname, sizeClass = 'w-10 h-10') {
    const initial = (String(nickname || '?').trim().charAt(0) || '?').toUpperCase();
    return `
        <svg viewBox="0 0 64 64" class="${sizeClass} shrink-0">
            <rect x="2" y="2" width="60" height="60" rx="14" fill="#0f0f0f" stroke="#ffffff" stroke-width="1.8" />
            <circle cx="32" cy="24" r="9" fill="#ffffff" />
            <path d="M16 52 Q18 37 32 37 Q46 37 48 52 Z" fill="#d4d4d4" />
            <rect x="40" y="6" width="18" height="16" rx="5" fill="#ffffff" />
            <text x="49" y="17" text-anchor="middle" fill="#050505" font-size="11" font-weight="900" font-family="Inter, sans-serif">${escapeHtml(initial)}</text>
        </svg>
    `;
}

// ==================== ХРАНИЛИЩЕ: СЕРВЕР (D1) ИЛИ БРАУЗЕР ====================
const bus = 'BroadcastChannel' in window ? new BroadcastChannel('spikers_flood_bus') : null;

const hubKey = (code) => `${STORAGE_KEY}_${code}`;

function readLocal(code = appState.hub.code) {
    try {
        return JSON.parse(store.get(hubKey(code)));
    } catch {
        return null;
    }
}

function writeLocal(db, code = appState.hub.code) {
    const value = JSON.stringify(db);
    try {
        localStorage.setItem(hubKey(code), value);
        memory.delete(hubKey(code));
    } catch (err) {
        if (err.name === 'QuotaExceededError') throw new Error('Память браузера заполнена — файл не сохранён.');
        memory.set(hubKey(code), value);
    }
    bus?.postMessage('changed');
}

const isPublic = () => appState.hub?.code === PUBLIC_CODE;
const adminCode = () => store.get('spikers_admin_code') || '';

async function api(path, body) {
    const invite = body?.invite || appState.hub?.code || '';
    const headers = { 'Content-Type': 'application/json', 'X-Invite': encodeURIComponent(invite) };
    if (invite === PUBLIC_CODE && adminCode()) headers['X-Admin-Code'] = encodeURIComponent(adminCode());
    const res = await fetch(path, {
        method: body ? 'POST' : 'GET',
        headers,
        body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `Ошибка сервера (${res.status})`), { status: res.status });
    return data;
}

// Локальная версия действий — те же правила, что и в src/worker.js
function applyLocal(action, payload) {
    const db = readLocal();
    const author = appState.user;
    const findMessage = () => {
        const msg = db.messages.find(m => m.id === payload.id);
        if (!msg) throw new Error('Сообщение не найдено');
        return msg;
    };

    if (action === 'message') db.messages.push(buildMessage(payload, author));
    else if (action === 'guide') db.guides.unshift(buildGuide(payload, author));
    else if (action === 'react') applyReaction(findMessage(), payload.emoji, author.id);
    else if (action === 'vote') applyVote(findMessage(), payload.option, author.id);
    else if (action === 'pvp_start') db.pvp = newMatch(payload.vsBot, author);
    else if (action === 'pvp_move') {
        if (!db.pvp) throw new Error('Нет активной дуэли');
        const announce = applyMove(db.pvp, payload.cell, author);
        if (announce) db.messages.push(buildMessage({ type: 'system', text: announce }, author));
    }
    db.messages = db.messages.slice(-200);
    writeLocal(db);
}

async function send(action, payload) {
    if (!appState.user) return false;
    try {
        if (appState.remote) await api('/api/action', { action, payload, invite: appState.hub.code, token: appState.token, nickname: appState.user.nickname });
        else applyLocal(action, payload);
        await refresh(); // сбой обновления не считается сбоем отправки
        return true;
    } catch (err) {
        showToast(err.message);
        return false;
    }
}

function mergeById(current, incoming) {
    const map = new Map(current.map(item => [item.id, item]));
    incoming.forEach(item => map.set(item.id, item));
    return [...map.values()].sort((a, b) => a.createdAt - b.createdAt);
}

let syncChain = Promise.resolve();
function sync() {
    // запросы идут по очереди, чтобы старый ответ не затёр новый
    syncChain = syncChain.catch(() => {}).then(doSync);
    return syncChain;
}

async function doSync() {
    if (!appState.user) return;
    const { hub } = appState;
    if (appState.remote) {
        const data = await api(`/api/state?since=${appState.since}`);
        if (hub !== appState.hub) return; // пока шёл запрос, сменили хаб
        appState.since = data.now;
        appState.messages = mergeById(appState.messages, data.messages).slice(-300);
        appState.guides = mergeById(appState.guides, data.guides);
        if (data.pvp !== undefined) appState.pvp = data.pvp;
        appState.members = data.members;
        appState.online = data.online;
    } else {
        const db = readLocal();
        if (!db) return;
        appState.messages = db.messages;
        appState.guides = [...db.guides].reverse();
        appState.pvp = db.pvp;
        appState.members = db.members.filter(m => Date.now() - m.lastSeen < 120000);
    }
    renderAll();
    pulseSyncDot();
    checkNewMessages({
        messages: appState.messages,
        userId: appState.user.id,
        visibleChannel: visibleChannel(),
        hubName: appState.hub.name,
        labels: CHANNEL_LABELS,
        describe: describeMessage,
        toast: showToast
    });
}

// Канал, который пользователь сейчас видит
function visibleChannel() {
    const chatShown = !$('chatTabPanel').classList.contains('hidden');
    return appState.user && chatShown && !document.hidden ? appState.channel : null;
}

function describeMessage(msg) {
    return msg.text || msg.sticker || (msg.type === 'poll' ? `Опрос: ${msg.question}`
        : msg.type === 'voice' ? 'Голосовое сообщение' : msg.type === 'video' ? 'Видео' : 'Фото');
}

async function onNotifyClick() {
    showToast(await toggleNotifications());
}

async function touchPresence() {
    if (!appState.user) return;
    if (appState.remote) {
        const { hub } = appState;
        const info = await api('/api/presence', { invite: hub.code, token: appState.token, nickname: appState.user.nickname });
        // админ-код могли сменить на сервере
        if (hub === appState.hub && hub.code === PUBLIC_CODE && hub.isAdmin !== info.isAdmin) {
            hub.isAdmin = info.isAdmin;
            applyRole();
        }
    } else {
        const db = readLocal();
        if (!db) return;
        db.members = db.members.filter(m => m.id !== appState.user.id && Date.now() - m.lastSeen < 120000);
        db.members.push({ ...appState.user, lastSeen: Date.now() });
        writeLocal(db);
    }
}

function setSyncStatus(text) {
    $('syncStatusText').textContent = text;
}

function onlineStatus() {
    if (isPublic()) return `Публичный канал • подписчиков онлайн: ${appState.online || 1}`;
    return appState.remote ? 'Приватный хаб • синхронизация онлайн' : 'Локальный режим • только этот браузер';
}

async function refresh() {
    try {
        await sync();
        setSyncStatus(onlineStatus());
    } catch {
        setSyncStatus('Нет связи с сервером, повторяю…');
    }
}

function pulseSyncDot() {
    const dot = $('liveSyncDot');
    dot.classList.add('scale-150');
    setTimeout(() => dot.classList.remove('scale-150'), 240);
}

// ==================== ЗАПУСК ====================
function init() {
    renderPvpGrid();
    renderQuizQuestion();
    initSpikeCanvas();
    const nickname = store.get('spikers_nickname') || '';
    $('joinNicknameInput').value = nickname;
    $('createNicknameInput').value = nickname;
    const invite = new URLSearchParams(location.search).get('invite');
    $('inviteCodeInput').value = normalizeInvite(invite || store.get('spikers_invite'));
    if ($('inviteCodeInput').value === PUBLIC_CODE && !invite) $('inviteCodeInput').value = '';

    $('joinHubForm').addEventListener('submit', handleJoinHub);
    if (normalizeInvite(invite) === PUBLIC_CODE) queueMicrotask(openPublicChannel);
    $('createHubForm').addEventListener('submit', handleCreateHub);
    $('chatForm').addEventListener('submit', handleSendText);
    $('pollForm').addEventListener('submit', handleCreatePoll);
    $('guideForm').addEventListener('submit', handleCreateGuide);
    $('mediaUrlInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendMediaUrl(); });

    const onLocalChange = () => { if (!appState.remote) refresh(); };
    if (bus) bus.onmessage = onLocalChange;
    window.addEventListener('storage', onLocalChange);

    let lastPoll = 0;
    setInterval(() => {
        if (!appState.remote || !appState.user) return;
        // в свёрнутой вкладке проверяем реже и только если уведомления включены
        if (document.hidden && (!notifyEnabled() || Date.now() - lastPoll < HIDDEN_POLL_MS)) return;
        lastPoll = Date.now();
        refresh();
    }, POLL_MS);
    setInterval(() => {
        if (appState.user && !document.hidden) touchPresence().catch(() => {});
    }, PRESENCE_MS);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden || !appState.user) return;
        if (visibleChannel()) markRead(appState.channel);
        touchPresence().then(refresh).catch(() => {});
    });
}

// ==================== ЭКРАН ВХОДА: ПРИГЛАШЕНИЕ ИЛИ НОВЫЙ ХАБ ====================
function showGateAlert(msg) {
    $('gateAlertText').textContent = msg;
    $('gateAlertBox').classList.remove('hidden');
}

function setGateMode(mode) {
    const base = 'py-2.5 px-3 rounded-2xl text-xs sm:text-sm transition cursor-pointer ';
    const active = base + 'font-extrabold bg-white text-black';
    const idle = base + 'font-bold bg-noirCard text-zinc-400 hover:text-white border border-noirBorder';
    const join = mode === 'join';
    $('tabJoinHub').className = join ? active : idle;
    $('tabCreateHub').className = join ? idle : active;
    $('joinHubForm').classList.toggle('hidden', !join);
    $('createHubForm').classList.toggle('hidden', join);
    $('gateAlertBox').classList.add('hidden');
}

// Есть ли на сервере база. Без неё (или в предпросмотре файла) всё хранится в браузере.
async function detectRemote() {
    if (window.SPIKERS_STANDALONE || location.protocol === 'file:') return false;
    let res;
    try {
        res = await fetch('/api/config');
    } catch {
        throw new Error('Не удалось связаться с сервером. Проверьте интернет и попробуйте ещё раз.');
    }
    if (res.status === 404) return false; // обычный статический хостинг
    if (!res.ok) throw new Error('Сервер временно недоступен, попробуйте ещё раз.');
    return Boolean((await res.json()).db);
}

let entering = false;
async function submitGate(action) {
    if (entering) return;
    entering = true;
    $('gateAlertBox').classList.add('hidden');
    try {
        await action();
    } catch (err) {
        showGateAlert(err.message);
    } finally {
        entering = false;
    }
}

function handleJoinHub(e) {
    e.preventDefault();
    submitGate(async () => {
        const code = normalizeInvite($('inviteCodeInput').value);
        const nickname = $('joinNicknameInput').value.trim();
        if (!code || !nickname) throw new Error('Введите код приглашения и никнейм.');
        if (code === PUBLIC_CODE) return enterPublic(nickname);
        await enterHub(await detectRemote(), code, nickname);
    });
}

function handleCreateHub(e) {
    e.preventDefault();
    submitGate(async () => {
        const name = cleanHubName($('createHubNameInput').value);
        const nickname = $('createNicknameInput').value.trim();
        if (!nickname) throw new Error('Введите никнейм админа.');
        const remote = await detectRemote();
        let code;
        if (remote) {
            ({ code } = await api('/api/hubs', { name, token: appState.token, nickname }));
        } else {
            code = newInviteCode();
            writeLocal({ name, adminId: appState.token, messages: [], guides: [], members: [], pvp: null }, code);
        }
        // если вход сорвётся, код останется в форме «Войти»
        $('inviteCodeInput').value = code;
        $('joinNicknameInput').value = nickname;
        setGateMode('join');
        await enterHub(remote, code, nickname);
        showToast(`👑 Хаб создан! Код приглашения: ${code}`);
    });
}

// ==================== ПУБЛИЧНЫЙ КАНАЛ ====================
async function enterPublic(nickname) {
    const remote = await detectRemote();
    if (!remote) throw new Error('Публичный канал работает только на сайте с подключённой базой данных.');
    const name = nickname || $('joinNicknameInput').value.trim() || 'Читатель';
    await enterHub(remote, PUBLIC_CODE, name);
}

function openPublicChannel() {
    submitGate(() => enterPublic());
}

// Показывает или прячет всё, что доступно только пишущим
function applyRole() {
    const channel = isPublic();
    const admin = Boolean(appState.hub?.isAdmin);
    document.body.classList.toggle('public-hub', channel);
    document.body.classList.toggle('readonly', channel && !admin);
    $('hubTypeBadge').textContent = channel ? '📢 Публичный канал' : '🔒 Приватный хаб';
    $('sidebarActiveUser').textContent = admin
        ? `👑 Админ: ${appState.user.nickname}`
        : `${channel ? 'Подписчик' : 'Участник'}: ${appState.user.nickname}`;
    $('sidebarInviteCode').textContent = appState.hub.code;
    $('adminBtn').textContent = admin ? '🚪 Выйти из админов' : '🔑 Стать админом';
    $('chatInput').placeholder = channel ? 'Новый пост в канал...' : `Написать сообщение в ${appState.hub.name}...`;
    if (channel && !admin) {
        clearReplyTarget();
        closeAttachPanel();
        closeModal('pollModal');
        closeModal('guideModal');
        cancelVoice();
    }
    if (channel && !admin && !$('gamePanel-pvp').classList.contains('hidden')) selectGame('spike');
    updateHeaderTitle();
}

async function toggleAdmin() {
    if (!isPublic()) return;
    if (appState.hub.isAdmin) {
        store.set('spikers_admin_code', '');
        appState.hub.isAdmin = false;
        applyRole();
        return showToast('Права админа на этом устройстве сняты');
    }
    const code = (window.prompt('Введите код админа:') || '').trim();
    if (!code) return;
    store.set('spikers_admin_code', code);
    try {
        await touchPresence();
    } catch (err) {
        store.set('spikers_admin_code', '');
        return showToast(err.message);
    }
    if (appState.hub?.isAdmin) {
        showToast('👑 Теперь вы админ канала');
        closeAllDrawers();
    } else {
        store.set('spikers_admin_code', '');
        showToast('Неверный код админа');
    }
}

async function enterHub(remote, code, nickname) {
    let userId = appState.token;
    let name;
    let isAdmin;
    if (remote) {
        ({ id: userId, hubName: name, isAdmin } = await api('/api/presence', { invite: code, token: appState.token, nickname }));
    } else {
        const db = readLocal(code);
        if (!db) throw new Error('Хаб с таким кодом не найден. Без базы данных он виден только в браузере, где был создан.');
        name = db.name;
        isAdmin = db.adminId === userId;
    }

    const switched = appState.hub?.code !== code || appState.remote !== remote;
    if (switched) {
        Object.assign(appState, { messages: [], guides: [], members: [], pvp: null, since: 0, channel: 'general' });
        feedChannel = null;
        clearReplyTarget();
        selectChannel('general');
    }
    appState.remote = remote;
    resetNotifications();
    if (switched) appState.hub = { code, name, isAdmin };
    appState.user = { id: userId, nickname };
    store.set('spikers_nickname', nickname);
    store.set('spikers_invite', code);

    $('sidebarHubName').textContent = name;
    $('sidebarUserAvatar').innerHTML = buildMemberBadgeSvg(nickname, 'w-11 h-11');
    appState.hub.isAdmin = isAdmin;
    applyRole();
    if (code === PUBLIC_CODE) selectChannel('general'); // в канале одна лента
    $('gatekeeperOverlay').classList.add('hidden');
    $('mainWorkspace').classList.remove('blur-sm', 'pointer-events-none');
    renderAll();

    await touchPresence();
    await refresh();
    const joinedKey = `spikers_joined_${code}`;
    if (code !== PUBLIC_CODE && !store.get(joinedKey)) {
        store.set(joinedKey, '1');
        await appendSystemMessage(`🏐 **${nickname}** зашёл в **${name}**.`);
    }
}

// Возврат на экран входа: сменить ник или хаб
function leaveHub() {
    if (!appState.user) return;
    $('inviteCodeInput').value = appState.hub.code;
    $('joinNicknameInput').value = appState.user.nickname;
    setGateMode('join');
    appState.user = null; // останавливает опрос и отметку «в сети»
    appState.hub = null;
    $('mainWorkspace').classList.add('blur-sm', 'pointer-events-none');
    $('gatekeeperOverlay').classList.remove('hidden');
    closeAllDrawers();
}

let toastTimer;
function showToast(text) {
    const toast = $('appToast');
    toast.textContent = text;
    toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.add('hidden'), 3000);
}

async function copyHubShareLink() {
    if (!appState.hub) return;
    const url = `${window.location.origin}${window.location.pathname}?invite=${appState.hub.code}`;
    try {
        await navigator.clipboard.writeText(url);
        showToast(appState.remote ? '✔ Ссылка-приглашение скопирована!' : 'Скопировано. На других устройствах заработает после подключения базы.');
    } catch {
        window.prompt('Скопируйте ссылку-приглашение:', url);
    }
}

// ==================== УЧАСТНИКИ ====================
let membersCache = '';
function renderMembersList() {
    const list = appState.members.length ? appState.members : (appState.user ? [appState.user] : []);
    $('membersCountBadge').textContent = String(isPublic() ? appState.online || 1 : list.length);
    const html = isPublic()
        ? '<div class="p-2 text-[11px] text-zinc-400">Это канал: список подписчиков скрыт.</div>'
        : list.map(m => `
        <div class="p-2 rounded-2xl bg-noirCard/70 border border-noirBorder flex items-center gap-2.5">
            ${buildMemberBadgeSvg(m.nickname, 'w-9 h-9')}
            <div class="min-w-0">
                <div class="text-xs font-extrabold text-white truncate">${escapeHtml(m.nickname)}</div>
                <div class="text-[10px] text-zinc-400 truncate">● В сети</div>
            </div>
        </div>
        `).join('');
    if (html !== membersCache) $('membersListContainer').innerHTML = membersCache = html;
}

function renderAll() {
    renderChatFeed();
    renderMembersList();
    renderGuidesList();
    renderPvpGrid();
}

// ==================== ВЕТКИ И СООБЩЕНИЯ ЧАТА ====================
function selectChannel(chId) {
    appState.channel = chId;
    clearReplyTarget();
    switchView('chat');
    updateHeaderTitle();
    CHANNELS.forEach(id => {
        $('chBtn-' + id).className = id === chId
            ? 'w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-black bg-white text-black transition cursor-pointer'
            : 'w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-bold text-zinc-300 hover:bg-noirCard transition cursor-pointer';
    });
    renderChatFeed();
    markRead(chId);
}

function updateHeaderTitle() {
    $('headerTitleText').textContent = isPublic()
        ? appState.hub.name
        : `${appState.hub?.name || '🏐 Spikers Flood 🏐'} — ${CHANNEL_LABELS[appState.channel]}`;
}

function switchView(viewName) {
    const isChat = viewName === 'chat';
    $('chatTabPanel').classList.toggle('hidden', !isChat);
    $('guidesTabPanel').classList.toggle('hidden', isChat);
    const base = 'px-2.5 py-1.5 rounded-xl text-xs cursor-pointer ';
    const active = base + 'bg-white text-black font-extrabold';
    const idle = base + 'bg-noirCard border border-noirBorder text-zinc-400 hover:text-white font-bold';
    $('topBtnChat').className = isChat ? active : idle;
    $('topBtnGuides').className = isChat ? idle : active;
    if (isChat) markRead(appState.channel);
    closeAllDrawers();
}

// Системные сообщения хранятся как текст; **жирный** добавляется после экранирования
function appendSystemMessage(text) {
    return send('message', { type: 'system', text });
}

function formatSystemText(text) {
    return escapeHtml(text)
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/\n/g, '<br>');
}

async function handleSendText(e) {
    e.preventDefault();
    if (!appState.user) return;
    const input = $('chatInput');
    const text = input.value.trim();
    if (!text) return;
    const replyTo = appState.replyTarget;
    input.value = '';
    clearReplyTarget();
    const ok = await send('message', { type: 'text', channel: appState.channel, text, replyTo });
    if (!ok && !input.value) input.value = text;
}

function sendStickerMessage(sticker) {
    send('message', { type: 'sticker', channel: appState.channel, sticker });
}

function setReplyTarget(msgId) {
    const msg = appState.messages.find(m => m.id === msgId);
    if (!msg) return;
    const snippet = msg.text || msg.sticker || (msg.type === 'poll' ? `Опрос: ${msg.question}` : msg.type === 'voice' ? 'Голосовое сообщение' : 'Медиафайл');
    appState.replyTarget = { author: msg.nickname || 'Участник', snippet: snippet.slice(0, 140) };
    $('replyAuthorLabel').textContent = appState.replyTarget.author;
    $('replySnippetLabel').textContent = appState.replyTarget.snippet;
    $('replyBar').classList.remove('hidden');
    $('chatInput').focus();
}

function clearReplyTarget() {
    appState.replyTarget = null;
    $('replyBar').classList.add('hidden');
}

function toggleReaction(id, emoji) {
    send('react', { id, emoji });
}

// ==================== ФОТО, ВИДЕО, ОПРОСЫ И ГОЛОСОВЫЕ ====================
function showMediaWarning(msg) {
    $('attachPanel').classList.remove('hidden');
    const box = $('mediaAttachWarning');
    box.textContent = msg;
    box.classList.remove('hidden');
    setTimeout(() => box.classList.add('hidden'), 4000);
}

function toggleAttachPanel() {
    $('attachPanel').classList.toggle('hidden');
}

function closeAttachPanel() {
    $('attachPanel').classList.add('hidden');
}

function toggleUrlRow() {
    $('mediaUrlRow').classList.toggle('hidden');
}

function readAsDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

async function onPhotoSelected(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file || !appState.user) return;
    if (file.size > 8 * 1024 * 1024) {
        return showMediaWarning('Фото слишком большое (лимит 8 МБ). Выберите файл поменьше или отправьте по ссылке.');
    }
    try {
        const img = new Image();
        img.src = await readAsDataUrl(file);
        await img.decode();
        const scale = Math.min(1, 680 / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#000000'; // прозрачность PNG в JPEG
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        closeAttachPanel();
        await send('message', { type: 'image', channel: appState.channel, mediaUrl: canvas.toDataURL('image/jpeg', 0.78), caption: file.name });
    } catch {
        showMediaWarning('Не удалось прочитать это изображение.');
    }
}

async function onVideoSelected(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file || !appState.user) return;
    if (file.size > MAX_VIDEO_BYTES) {
        return showMediaWarning('Видео больше 1 МБ. Отправьте его прямой ссылкой (.mp4 / .webm).');
    }
    const mediaUrl = await readAsDataUrl(file);
    closeAttachPanel();
    send('message', { type: 'video', channel: appState.channel, mediaUrl, caption: file.name });
}

async function sendMediaUrl() {
    if (!appState.user) return;
    const mediaUrl = $('mediaUrlInput').value.trim();
    if (!mediaUrl) return;
    if (!/^https?:\/\//i.test(mediaUrl)) return showMediaWarning('Ссылка должна начинаться с http:// или https://');
    const type = /\.(mp4|webm|ogg)(\?.*)?$/i.test(mediaUrl) ? 'video' : 'image';
    if (await send('message', { type, channel: appState.channel, mediaUrl, caption: '' })) {
        $('mediaUrlInput').value = '';
        $('mediaUrlRow').classList.add('hidden');
        closeAttachPanel();
    }
}

async function handleCreatePoll(e) {
    e.preventDefault();
    const question = $('pollQuestionInput').value.trim();
    const options = [...document.querySelectorAll('.poll-option-field')]
        .map(el => el.value.trim()).filter(Boolean).map(label => ({ label }));
    if (!question || options.length < 2) return;
    if (await send('message', { type: 'poll', channel: appState.channel, question, options })) {
        $('pollForm').reset();
        closeModal('pollModal');
    }
}

function votePollOption(id, option) {
    send('vote', { id, option });
}

async function startVoice() {
    if (!appState.user || appState.voice) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
        return showToast('Этот браузер не умеет записывать звук.');
    }
    const voice = appState.voice = { chunks: [], seconds: 0, channel: appState.channel };
    try {
        voice.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
        appState.voice = null;
        return showToast('Нет доступа к микрофону.');
    }
    voice.recorder = new MediaRecorder(voice.stream, { audioBitsPerSecond: 32000 });
    voice.recorder.ondataavailable = (ev) => { if (ev.data.size) voice.chunks.push(ev.data); };
    voice.recorder.start();
    $('voiceElapsed').textContent = '00:00';
    $('voiceBar').classList.remove('hidden');
    voice.timer = setInterval(() => {
        voice.seconds++;
        $('voiceElapsed').textContent = `00:${String(voice.seconds).padStart(2, '0')}`;
        if (voice.seconds >= 30) finishVoice(true);
    }, 1000);
}

function cancelVoice() {
    finishVoice(false);
}

function finishVoice(shouldSend) {
    const voice = appState.voice;
    if (!voice?.recorder) return;
    appState.voice = null;
    clearInterval(voice.timer);
    $('voiceBar').classList.add('hidden');
    voice.recorder.onstop = async () => {
        voice.stream.getTracks().forEach(t => t.stop());
        if (!shouldSend) return;
        const blob = new Blob(voice.chunks, { type: voice.recorder.mimeType || 'audio/webm' });
        const audioSrc = await readAsDataUrl(blob);
        if (audioSrc.length > MAX_MEDIA_CHARS) return showToast('Запись слишком большая.');
        send('message', { type: 'voice', channel: voice.channel, audioSrc, duration: Math.max(1, voice.seconds) });
    };
    voice.recorder.stop();
}

let player = null;
function playVoiceClip(msgId) {
    const msg = appState.messages.find(m => m.id === msgId);
    if (!msg?.audioSrc) return;
    player?.audio.pause();
    const wasPlaying = player?.id === msgId;
    player?.done('Голосовое');
    if (wasPlaying) return;

    const audio = new Audio(msg.audioSrc);
    const set = (icon, text) => {
        const btn = $('playVoiceBtn-' + msgId);
        const status = $('voiceStatus-' + msgId);
        if (btn) btn.textContent = icon;
        if (status) status.textContent = text;
    };
    player = { id: msgId, audio, done: (text) => { set('▶', text); player = null; } };
    set('⏸', 'Играет...');
    audio.onended = () => player?.done('Прослушано');
    audio.play().catch(() => player?.done('Не воспроизводится'));
}

function messageBodyHtml(msg) {
    const caption = msg.caption ? `<div class="text-[11px] text-zinc-400">${escapeHtml(msg.caption)}</div>` : '';
    if (msg.type === 'text') {
        return `<div class="text-sm text-white whitespace-pre-wrap break-words">${escapeHtml(msg.text)}</div>`;
    }
    if (msg.type === 'sticker') {
        return `<div class="text-lg sm:text-xl font-black text-white tracking-wide py-1">${escapeHtml(msg.sticker)}</div>`;
    }
    if (msg.type === 'image') {
        return `
            <div class="space-y-1">
                <img src="${escapeHtml(msg.mediaUrl)}" alt="Фото" loading="lazy" onclick="openImageLightbox('${msg.id}')"
                    onerror="this.onerror=null; this.alt='Не удалось загрузить изображение'"
                    class="rounded-xl max-h-60 w-auto object-cover border border-noirBorder cursor-pointer">
                ${caption}
            </div>`;
    }
    if (msg.type === 'video') {
        return `
            <div class="space-y-1">
                <video src="${escapeHtml(msg.mediaUrl)}" controls preload="metadata" class="rounded-xl max-h-60 w-full bg-black border border-noirBorder"></video>
                ${caption}
            </div>`;
    }
    if (msg.type === 'voice') {
        return `
            <div class="flex items-center gap-3 bg-noirBg border border-noirBorder rounded-2xl px-3 py-2 min-w-[200px]">
                <button type="button" id="playVoiceBtn-${msg.id}" onclick="playVoiceClip('${msg.id}')"
                    class="w-8 h-8 rounded-full bg-white hover:bg-zinc-200 text-black font-black text-xs flex items-center justify-center shrink-0 cursor-pointer">▶</button>
                <div class="flex-1 min-w-0">
                    <div class="flex items-center gap-0.5 h-3.5">
                        ${[35, 80, 50, 95, 65, 85, 45, 75, 60, 90].map(p => `<span class="flex-1 bg-white rounded-full" style="height:${p}%"></span>`).join('')}
                    </div>
                    <div class="flex items-center justify-between text-[10px] font-mono text-zinc-400 mt-1">
                        <span>00:${String(Number(msg.duration) || 1).padStart(2, '0')}</span>
                        <span id="voiceStatus-${msg.id}">Голосовое</span>
                    </div>
                </div>
            </div>`;
    }
    if (msg.type === 'poll') {
        const total = msg.options.reduce((sum, o) => sum + o.votes.length, 0);
        const options = msg.options.map((opt, idx) => {
            const count = opt.votes.length;
            const pct = total ? Math.round((count / total) * 100) : 0;
            const checked = opt.votes.includes(appState.user.id);
            return `
                <button type="button" onclick="votePollOption('${msg.id}', ${idx})"
                    class="w-full text-left relative overflow-hidden rounded-xl border p-2.5 transition cursor-pointer ${checked ? 'border-white bg-white/10' : 'border-noirBorder bg-noirBg hover:border-zinc-500'}">
                    <div class="absolute inset-y-0 left-0 bg-white/20 transition-all duration-300" style="width:${pct}%"></div>
                    <div class="relative z-10 flex items-center justify-between gap-2 text-xs font-bold">
                        <span class="text-white">${checked ? '✔ ' : ''}${escapeHtml(opt.label)}</span>
                        <span class="font-mono text-white">${pct}% (${count})</span>
                    </div>
                </button>`;
        }).join('');
        return `
            <div class="min-w-[230px] sm:min-w-[270px] space-y-2">
                <div class="text-[10px] font-mono uppercase text-zinc-400">📊 Опрос</div>
                <div class="text-sm font-black text-white">${escapeHtml(msg.question)}</div>
                <div class="space-y-1.5">${options}</div>
                <div class="text-[10px] text-zinc-500">Всего голосов: ${total}</div>
            </div>`;
    }
    return '';
}

function messageHtml(msg) {
    const time = new Date(msg.createdAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    if (msg.type === 'system') {
        return `
            <div class="mx-auto max-w-xl px-4 py-2.5 rounded-2xl bg-noirPanel border border-noirBorder text-center text-xs text-zinc-200 break-words">
                ${formatSystemText(msg.text)}
                <div class="text-[10px] font-mono text-zinc-500 mt-1">${time}</div>
            </div>`;
    }

    const reactions = Object.entries(msg.reactions || {}).map(([emo, voters]) => {
        if (!voters.length || !REACTIONS.includes(emo)) return '';
        const mine = voters.includes(appState.user.id);
        return `
            <button type="button" onclick="toggleReaction('${msg.id}', '${emo}')"
                class="px-2 py-0.5 rounded-full text-xs font-bold border transition cursor-pointer ${mine ? 'bg-white text-black border-white' : 'bg-noirCard border-noirBorder text-zinc-300'}">
                <span class="bw-icon">${emo}</span> ${voters.length}
            </button>`;
    }).join('');

    const reply = msg.replyTo ? `
        <div class="mb-1 pl-2.5 pr-2 py-1 rounded-r-xl bg-noirPanel border-l-2 border-white text-xs text-zinc-400 truncate max-w-md">
            <strong class="text-white">${escapeHtml(msg.replyTo.author)}:</strong> ${escapeHtml(msg.replyTo.snippet)}
        </div>` : '';

    return `
        <div class="flex items-start gap-2.5">
            ${buildMemberBadgeSvg(msg.nickname, 'w-10 h-10')}
            <div class="flex-1 min-w-0">
                <div class="flex flex-wrap items-center gap-1.5 mb-1">
                    <span class="text-xs sm:text-sm font-black text-white">${escapeHtml(msg.nickname)}</span>
                    <span class="text-[10px] font-mono text-zinc-500">${time}</span>
                </div>
                ${reply}
                <div class="inline-block max-w-full sm:max-w-xl bg-noirCard border border-noirBorder rounded-2xl rounded-tl-sm px-3.5 py-2.5">
                    ${messageBodyHtml(msg)}
                </div>
                <div class="flex flex-wrap items-center gap-1.5 mt-1">
                    ${reactions}
                    <div class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-noirPanel border border-noirBorder text-xs">
                        ${REACTIONS.map(emo => `<button type="button" onclick="toggleReaction('${msg.id}', '${emo}')" class="hover:scale-125 transition cursor-pointer bw-icon">${emo}</button>`).join('')}
                        <span class="admin-only text-zinc-700">|</span>
                        <button type="button" onclick="setReplyTarget('${msg.id}')" class="admin-only text-[10px] font-bold text-zinc-300 hover:text-white cursor-pointer">Ответить</button>
                    </div>
                </div>
            </div>
        </div>`;
}

// Перерисовываем только изменившиеся сообщения: видео не сбрасывается, прокрутка не прыгает
const feedNodes = new Map(); // id -> { node, html }
let feedChannel = null;
function renderChatFeed() {
    if (!appState.user) return;
    const container = $('chatFeedContainer');
    const items = appState.messages.filter(m => m.channel === appState.channel);
    const switched = feedChannel !== appState.channel;
    const atBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 80;

    if (switched || !items.length) {
        container.replaceChildren();
        feedNodes.clear();
        feedChannel = appState.channel;
    }
    if (!items.length) {
        container.innerHTML = `
            <div class="text-center py-12 space-y-1.5">
                <div class="text-3xl bw-icon">🏐</div>
                <div class="text-sm font-black text-white">Ветка пуста</div>
                <div class="text-xs text-zinc-500">Напиши сообщение, прикрепи медиа, создай опрос или запиши голосовое.</div>
            </div>`;
        return;
    }

    const ids = new Set(items.map(m => m.id));
    [...container.children].forEach(el => { if (!ids.has(el.dataset.id)) el.remove(); });
    for (const id of [...feedNodes.keys()]) if (!ids.has(id)) feedNodes.delete(id);

    let added = false;
    items.forEach((msg, i) => {
        const html = messageHtml(msg);
        let entry = feedNodes.get(msg.id);
        if (!entry) {
            const node = document.createElement('div');
            node.dataset.id = msg.id;
            node.className = 'anim-in';
            entry = { node, html: '' };
            feedNodes.set(msg.id, entry);
            added = true;
        }
        if (entry.html !== html) entry.node.innerHTML = entry.html = html;
        if (container.children[i] !== entry.node) container.insertBefore(entry.node, container.children[i] || null);
    });

    if (switched || (added && (atBottom || items.at(-1).authorId === appState.user.id))) {
        container.scrollTop = container.scrollHeight;
    }
}

// ==================== СОВЕТЫ И ГАЙДЫ ====================
async function handleCreateGuide(e) {
    e.preventDefault();
    const ok = await send('guide', {
        title: $('guideTitleInput').value,
        category: $('guideCategoryInput').value,
        body: $('guideBodyInput').value
    });
    if (ok) {
        $('guideForm').reset();
        closeModal('guideModal');
    }
}

const allGuides = () => [...[...appState.guides].reverse(), ...DEFAULT_GUIDES];

let guidesCache = '';
function renderGuidesList() {
    const html = allGuides().map(g => `
        <div class="bg-noirPanel border border-noirBorder rounded-2xl p-4 flex flex-col justify-between gap-3">
            <div>
                <div class="flex items-center justify-between gap-2 mb-2">
                    <span class="px-2 py-0.5 rounded bg-white text-black text-[10px] font-black">${escapeHtml(g.category)}</span>
                    <span class="text-[10px] text-zinc-400">Автор: <strong class="text-white">${escapeHtml(g.author)}</strong></span>
                </div>
                <h4 class="text-sm font-black text-white mb-1 break-words">${escapeHtml(g.title)}</h4>
                <p class="text-xs text-zinc-300 leading-relaxed whitespace-pre-wrap break-words">${escapeHtml(g.body)}</p>
            </div>
            <button type="button" onclick="shareGuideToChat('${g.id}')"
                class="admin-only self-start text-xs font-extrabold text-white underline hover:text-zinc-300 cursor-pointer">Обсудить в чате →</button>
        </div>
    `).join('');
    if (html !== guidesCache) $('guidesListContainer').innerHTML = guidesCache = html;
}

function shareGuideToChat(guideId) {
    const guide = allGuides().find(g => g.id === guideId);
    if (!guide) return;
    switchView('chat');
    send('message', { type: 'text', channel: appState.channel, text: `📘 Гайд: «${guide.title}» — кто как играет эту фишку?` });
}

// ==================== МИНИ-ИГРЫ ====================
// Игра 1: Идеальный Спайк (шкала тайминга с движущимся маркером)
let spikePos = 0.1;
let spikeDir = 1;
let spikeSpeed = 0.014; // доля шкалы за кадр при 60 Гц

function initSpikeCanvas() {
    const canvas = $('spikeArenaCanvas');
    const ctx = canvas.getContext('2d');
    let last = performance.now();

    function draw(now) {
        requestAnimationFrame(draw);
        // одинаковая скорость на экранах 60 и 120 Гц
        const frames = Math.min(3, (now - last) / (1000 / 60));
        last = now;
        spikePos += spikeDir * spikeSpeed * frames;
        if (spikePos >= 1) { spikePos = 1; spikeDir = -1; }
        if (spikePos <= 0) { spikePos = 0; spikeDir = 1; }

        const w = canvas.clientWidth;
        const h = canvas.clientHeight;
        if (!w || !h) return; // панель скрыта
        if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
        }
ctx.fillStyle = '#050505';
        ctx.fillRect(0, 0, w, h);

        const padX = Math.max(18, w * 0.08);
        const trackW = Math.max(40, w - padX * 2);
        const trackY = h * 0.56;
        const trackH = 22;

        // Шкала тайминга
        ctx.fillStyle = '#151515';
        ctx.fillRect(padX, trackY, trackW, trackH);
        ctx.strokeStyle = '#2b2b2b';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(padX, trackY, trackW, trackH);

        // Идеальная белая зона в центре шкалы
        const zoneW = trackW * 0.24;
        const zoneX = padX + (trackW - zoneW) * 0.5;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
        ctx.fillRect(zoneX, trackY, zoneW, trackH);
        ctx.strokeStyle = '#ffffff';
        ctx.strokeRect(zoneX, trackY, zoneW, trackH);

        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 11px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('ИДЕАЛЬНАЯ ЗОНА УДАРА', w * 0.5, trackY - 14);

        const markerX = padX + spikePos * trackW;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(markerX - 4, trackY - 7, 8, trackH + 14);
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(markerX - 4, trackY - 7, 8, trackH + 14);
    }
    requestAnimationFrame(draw);
}

function hitSpikeBall() {
    const msgEl = $('spikeStatusMsg');
    if (Math.abs(spikePos - 0.5) <= 0.12) {
        appState.spikeStreak++;
        appState.spikeBest = Math.max(appState.spikeBest, appState.spikeStreak);
        spikeSpeed = Math.min(0.036, 0.014 + appState.spikeStreak * 0.0025);
        msgEl.textContent = `⚡ Идеальный спайк! Серия: ${appState.spikeStreak}`;
    } else {
        msgEl.textContent = '✕ Промах по шкале! Серия сброшена';
        appState.spikeStreak = 0;
        spikeSpeed = 0.014;
    }
    $('spikeStreakVal').textContent = String(appState.spikeStreak);
    $('spikeBestVal').textContent = String(appState.spikeBest);
}

function postSpikeToChat() {
    if (!appState.user) return;
    appendSystemMessage(`🏐⚡ **${appState.user.nickname}** выбил серию: **${appState.spikeBest}** идеальных спайков!`);
    closeAllDrawers();
}

// Игра 2: Онлайн PvP 3x3
async function startPvpGame(vsBot) {
    if (await send('pvp_start', { vsBot }) && !vsBot) {
        appendSystemMessage(`⚔️ **${appState.user.nickname}** открыл онлайн-дуэль **3×3** в Мини-играх!`);
    }
}

function playPvpCell(cell) {
    const m = appState.pvp;
    if (!appState.user || !m || m.winner || m.board[cell]) return;
    send('pvp_move', { cell });
}

let pvpCache = '';
function renderPvpGrid() {
    const m = appState.pvp;
    $('pvpXName').textContent = m ? m.playerX.name : '—';
    $('pvpOName').textContent = m ? (m.playerO ? m.playerO.name : 'Свободно') : '—';

    let status = 'Создай дуэль или присоединись';
    if (m?.winner) {
        status = m.winner === 'draw' ? '🤝 Ничья!' : `🏆 Победил: ${m.winner === 'X' ? m.playerX.name : m.playerO?.name || 'O'}`;
    } else if (m) {
        status = `Ход: ${m.turn === 'X' ? '✕' : '◯'}`;
    }
    $('pvpTurnStatus').textContent = status;

    const html = m
        ? m.board.map((val, idx) => `
            <button type="button" onclick="playPvpCell(${idx})"
                class="h-16 rounded-xl bg-noirBg border border-noirBorder hover:border-white text-2xl font-black text-white flex items-center justify-center cursor-pointer transition">${val === 'X' ? '✕' : val === 'O' ? '◯' : ''}</button>`).join('')
        : '<div class="h-16 rounded-xl bg-noirBg border border-noirBorder"></div>'.repeat(9);
    if (html !== pvpCache) $('pvpCellsGrid').innerHTML = pvpCache = html;
}

function selectGame(game) {
    const base = 'py-2 px-1 rounded-xl text-[11px] cursor-pointer ';
    ['spike', 'pvp', 'td', 'quiz'].forEach(id => {
        $('gamePanel-' + id).classList.toggle('hidden', id !== game);
        $('gBtn-' + id).className = base + (id === game
            ? 'bg-white text-black font-black'
            : 'bg-noirCard text-zinc-400 hover:text-white border border-noirBorder font-bold');
    });
}

// Игра 3: Правда или Действие
let activeTdCard = null;
function pickTruthOrDare(type) {
    const bank = type === 'truth' ? TRUTHS_BANK : DARES_BANK;
    activeTdCard = {
        label: type === 'truth' ? 'ПРАВДА' : 'ДЕЙСТВИЕ',
        prompt: bank[Math.floor(Math.random() * bank.length)]
    };
    $('tdModeBadge').textContent = activeTdCard.label;
    $('tdPromptText').textContent = activeTdCard.prompt;
    $('tdAnswerBox').classList.remove('hidden');
}

function sendTdAnswerToChat() {
    if (!appState.user || !activeTdCard) return;
    const answer = $('tdAnswerInput').value.trim().slice(0, 300);
    if (!answer) return;
    $('tdAnswerInput').value = '';
    appendSystemMessage(`🎭 **${appState.user.nickname}** (${activeTdCard.label}): «${activeTdCard.prompt}»\nОтвет: **${answer}**`);
    closeAllDrawers();
}

// Игра 4: Spike-Викторина
function renderQuizQuestion() {
    const item = QUIZ_BANK[appState.quizIndex % QUIZ_BANK.length];
    $('quizQuestionBox').textContent = item.q;
    $('quizFeedbackBox').classList.add('hidden');
    // перемешиваем: в банке правильный ответ всегда первый
    const order = item.opts.map((_, i) => i).sort(() => Math.random() - 0.5);
    $('quizOptionsBox').innerHTML = order.map(idx => `
        <button type="button" onclick="answerQuiz(${idx})"
            class="w-full text-left p-2.5 rounded-xl bg-noirBg hover:bg-noirHover border border-noirBorder hover:border-white text-xs font-bold text-white cursor-pointer transition">${escapeHtml(item.opts[idx])}</button>
    `).join('');
}

function answerQuiz(choice) {
    if (appState.quizLocked) return; // без накрутки повторными кликами
    appState.quizLocked = true;
    const item = QUIZ_BANK[appState.quizIndex % QUIZ_BANK.length];
    const fb = $('quizFeedbackBox');
    if (choice === item.ans) {
        appState.quizScore += 10;
        $('quizScoreVal').textContent = String(appState.quizScore);
        fb.textContent = '✔ Верно! +10 очков';
        fb.className = 'p-2 rounded-xl text-center text-xs font-black bg-white text-black';
    } else {
        fb.textContent = `✕ Неверно. Правильно: ${item.opts[item.ans]}`;
        fb.className = 'p-2 rounded-xl text-center text-xs font-bold bg-noirBg border border-white/40 text-white';
    }
    setTimeout(() => {
        appState.quizIndex++;
        appState.quizLocked = false;
        renderQuizQuestion();
    }, 1100);
}

function postQuizScoreToChat() {
    if (!appState.user) return;
    appendSystemMessage(`🧠 **${appState.user.nickname}** набрал **${appState.quizScore}** очков в Волейбольном Квизе!`);
    closeAllDrawers();
}

// ==================== МОДАЛКИ, ЯЩИКИ И УТИЛИТЫ ====================
function openModal(id) {
    $(id).classList.remove('hidden');
}

function closeModal(id) {
    $(id).classList.add('hidden');
}

function openImageLightbox(msgId) {
    const msg = appState.messages.find(m => m.id === msgId);
    if (!msg) return;
    const img = new Image();
    img.src = msg.mediaUrl;
    img.className = 'max-h-[80vh] max-w-full object-contain';
    $('lightboxBody').replaceChildren(img);
    openModal('lightboxModal');
}

function openDrawer(drawerId) {
    $(drawerId).classList.remove('-translate-x-full', 'translate-x-full');
    $('drawerBackdrop').classList.remove('hidden');
}

function closeAllDrawers() {
    $('leftDrawer').classList.add('-translate-x-full');
    $('rightDrawer').classList.add('translate-x-full');
    $('drawerBackdrop').classList.add('hidden');
}

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Функции, которые вызываются из onclick="..." в разметке
Object.assign(window, {
    openPublicChannel, toggleAdmin, onNotifyClick, answerQuiz, cancelVoice, leaveHub, setGateMode, clearReplyTarget, closeAllDrawers, closeModal,
    copyHubShareLink, finishVoice, hitSpikeBall, onPhotoSelected, onVideoSelected,
    openDrawer, openImageLightbox, openModal, pickTruthOrDare, playPvpCell, playVoiceClip,
    postQuizScoreToChat, postSpikeToChat, selectChannel, selectGame, sendMediaUrl,
    sendStickerMessage, sendTdAnswerToChat, setReplyTarget, shareGuideToChat, startPvpGame,
    startVoice, switchView, toggleAttachPanel, toggleReaction, toggleUrlRow, votePollOption
});

init(); // модуль выполняется после разбора HTML
