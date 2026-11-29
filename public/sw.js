// Нужен для всплывающих уведомлений на Android. Ничего не кэширует.
self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    event.waitUntil((async () => {
        const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        if (tabs.length) return tabs[0].focus();
        return self.clients.openWindow('/');
    })());
});
