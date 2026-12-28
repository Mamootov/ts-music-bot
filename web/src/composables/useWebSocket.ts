import { ref, onUnmounted } from 'vue';
import { usePlayerStore } from '../stores/player.js';

export function useWebSocket() {
  const connected = ref(false);
  let ws: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let closedManually = false;

  function connect() {
    closedManually = false;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws`;

    const socket = new WebSocket(url);
    ws = socket;

    socket.onopen = () => {
      if (ws !== socket) return;
      connected.value = true;
      console.log('WebSocket connected');
    };

    socket.onmessage = (event) => {
      if (ws !== socket) return;
      const data = JSON.parse(event.data);
      const store = usePlayerStore();

      switch (data.type) {
        case 'init': {
          const incomingIds = new Set<string>();
          for (const bot of data.bots) {
            incomingIds.add(bot.id);
            store.updateBotStatus(bot.id, bot);
          }
          for (const existing of [...store.bots]) {
            if (!incomingIds.has(existing.id)) {
              store.removeBotStatus(existing.id);
            }
          }
          if (!store.activeBotId && store.bots.length > 0) {
            store.activeBotId = store.bots[0].id;
          } else if (store.activeBotId && !incomingIds.has(store.activeBotId)) {
            store.activeBotId = store.bots[0]?.id ?? null;
          }
          if (store.activeBotId) {
            void store.fetchQueueForBot(store.activeBotId);
          }
          break;
        }
        case 'stateChange':
          store.updateBotStatus(data.botId, data.status);
          if (data.queue) {
            store.setQueue(data.botId, data.queue);
          } else {
            // Queue not included in event; refresh for this specific bot
            store.fetchQueueForBot(data.botId);
          }
          break;
        case 'botConnected':
          store.updateBotStatus(data.botId, data.status);
          break;
        case 'botDisconnected':
          // Bot disconnected from TS3 but still exists — update status, don't remove
          if (data.status) {
            store.updateBotStatus(data.botId, data.status);
          } else {
            const existing = store.bots.find((b) => b.id === data.botId);
            if (existing) {
              store.updateBotStatus(data.botId, {
                ...existing,
                connected: false,
                playing: false,
                paused: false,
                currentSong: null,
              });
            }
          }
          break;
        case 'botRemoved':
          // Bot was deleted from the server — drop from local state entirely
          store.removeBotStatus(data.botId);
          if (store.activeBotId === data.botId) {
            store.activeBotId = store.bots[0]?.id ?? null;
          }
          break;
      }
    };

    socket.onclose = () => {
      if (ws === socket) {
        ws = null;
        connected.value = false;
      }
      if (!closedManually && !reconnectTimer) {
        // Reconnect after 3 seconds
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          if (!closedManually) connect();
        }, 3000);
      }
    };

    socket.onerror = () => {
      socket.close();
    };
  }

  function disconnect() {
    closedManually = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    const active = ws;
    ws = null;
    connected.value = false;
    active?.close();
  }

  onUnmounted(disconnect);

  return { connected, connect, disconnect };
}
