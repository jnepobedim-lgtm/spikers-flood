// Уведомления о новых сообщениях: счётчики, звук и системные уведомления.
// Работают, пока вкладка с сайтом открыта (в том числе свёрнутая).

const BASE_TITLE = document.title;
const unread = {};          // канал -> число непрочитанных
let known = null;           // id уже виденных сообщений (null = ещё не загружали)
let enabled = false;
let audioCtx = null;

try { enabled = localStorage.getItem('spikers_notify') === '1'; } catch {}

const registration = 'serviceWorker' in navigator
    ? navigator.serviceWorker.register('/sw.js').catch(() => null)
    : Promise.resolve(null);

export const notifyEnabled = () => enabled;

function paintButton() {
    const btn = document.getElementById('notifyBtn');
    btn.textContent = enabled ? '🔔' : '🔕';
    btn.title = enabled ? 'Уведомления включены' : 'Уведомления выключены';
}

function paintBadges() {
    let total = 0;
    document.querySelectorAll('[data-unread]').forEach(badge => {
        const n = unread[badge.dataset.unread] || 0;
        badge.textContent = n > 99 ? '99+' : n;
        badge.classList.toggle('hidden', !n);
        total += n;
    });
    document.getElementById('menuUnreadDot').classList.toggle('hidden', !total);
    document.title = total ? `(${total}) ${BASE_TITLE}` : BASE_TITLE;
}

// Браузер разрешает звук только после нажатия пользователя
function unlockAudio() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    audioCtx ||= new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
}
document.addEventListener('pointerdown', () => { if (enabled) unlockAudio(); });

function beep() {
    if (!audioCtx || audioCtx.state !== 'running') return;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    const t = audioCtx.currentTime;
    osc.frequency.setValueAtTime(660, t);
    osc.frequency.setValueAtTime(880, t + 0.12);
    gain.gain.setValueAtTime(0.12, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t);
    osc.stop(t + 0.35);
}

async function systemNotice(title, body) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const options = { body, tag: 'spikers-chat', renotify: true };
    try {
        const reg = await registration;
        // на Android уведомления показываются только через service worker
        if (reg) await (await navigator.serviceWorker.ready).showNotification(title, options);
        else new Notification(title, options);
    } catch {}
}

// Нажатие на колокольчик. Возвращает текст подсказки для пользователя.
export async function toggleNotifications() {
    enabled = !enabled;
    try { localStorage.setItem('spikers_notify', enabled ? '1' : '0'); } catch {}
    paintButton();
    if (!enabled) return '🔕 Уведомления выключены';

    unlockAudio();
    if (!('Notification' in window)) return '🔔 Звук включён. Всплывающие уведомления этот браузер не поддерживает.';
    let permission = Notification.permission;
    if (permission === 'default') {
        try { permission = await Notification.requestPermission(); } catch {}
    }
    beep();
    return permission === 'granted'
        ? '🔔 Уведомления включены'
        : '🔔 Звук включён. Всплывающие уведомления запрещены в настройках браузера.';
}

// Вызывается при входе в хаб
export function resetNotifications() {
    known = null;
    Object.keys(unread).forEach(key => delete unread[key]);
    paintButton();
    paintBadges();
}

export function markRead(channel) {
    if (!unread[channel]) return;
    delete unread[channel];
    paintBadges();
}

// visibleChannel — канал, который сейчас на экране (null, если чат не виден)
export function checkNewMessages({ messages, userId, visibleChannel, hubName, labels, describe, toast }) {
    if (!known) { // первая загрузка: старые сообщения не считаются новыми
        known = new Set(messages.map(m => m.id));
        return;
    }
    const fresh = messages.filter(m => !known.has(m.id));
    fresh.forEach(m => known.add(m.id));

    const missed = fresh.filter(m => m.type !== 'system' && m.authorId !== userId && m.channel !== visibleChannel);
    if (!missed.length) return;
    missed.forEach(m => { unread[m.channel] = (unread[m.channel] || 0) + 1; });
    paintBadges();

    if (!enabled) return;
    const last = missed.at(-1);
    const text = `${last.nickname}: ${describe(last)}`.slice(0, 120);
    beep();
    if (document.hidden) systemNotice(`${hubName} — ${labels[last.channel]}`, text);
    else toast(`${labels[last.channel]} • ${text}`);
}
