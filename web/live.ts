type Connection = { state: string; transport: 'websocket' | 'sse' | 'polling' };
type Options = {
  serverId: string;
  api: (path: string) => Promise<any>;
  onStatus: (s: any) => void;
  onLog: (entry: { id: string; line: string }) => void;
  onConnection: (connection: Connection) => void;
  onDenied: () => void;
};
const validCursor = /^\d{1,15}-\d{1,10}$/;
function later(a: string, b: string) {
  const [am, as] = a.split('-').map(BigInt),
    [bm, bs] = b.split('-').map(BigInt);
  return am > bm || (am === bm && as > bs);
}
export function subscribeConsole(options: Options) {
  const base = 'https://apic.phirmy.com/v1/servers/' + options.serverId;
  let stopped = false,
    ws: WebSocket | undefined,
    sse: EventSource | undefined,
    cursor = '0-0',
    upstream = 'connecting',
    attempt = 0,
    primary = false,
    polling = false,
    lastFrame = Date.now();
  let reconnect: ReturnType<typeof setTimeout> | undefined,
    deadline: ReturnType<typeof setTimeout> | undefined;
  const seen = new Set<string>();
  const state = (transport: Connection['transport'], value = upstream) =>
    !stopped && options.onConnection({ state: value, transport });
  const line = (entry: any) => {
    if (
      stopped ||
      !validCursor.test(entry?.id) ||
      typeof entry.line !== 'string' ||
      entry.line.length > 5000
    )
      return;
    if (seen.has(entry.id) || !later(entry.id, cursor)) return;
    cursor = entry.id;
    seen.add(entry.id);
    if (seen.size > 600) {
      const first = seen.values().next().value!;
      seen.delete(first);
    }
    options.onLog(entry);
  };
  const denied = () => {
    if (stopped) return;
    stop();
    options.onDenied();
  };
  const snapshot = async () => {
    if (stopped || polling) return;
    polling = true;
    try {
      const data = await options.api('/v1/servers/' + options.serverId + '/logs');
      if (stopped || primary) return;
      for (const entry of data.lines || []) line(entry);
      if (!primary && !sse) state('polling', 'reconnecting');
    } catch (e: any) {
      if ([401, 403, 404].includes(e.status)) denied();
    } finally {
      polling = false;
    }
  };
  const message = (type: string, data: any, transport: Connection['transport']) => {
    if (stopped) return;
    if (type === 'status' && data?.id === options.serverId) options.onStatus(data);
    if (type === 'log') line(data);
    if (type === 'console' && ['connecting', 'connected', 'reconnecting'].includes(data?.state)) {
      upstream = data.state;
      state(transport);
    }
  };
  const fallback = () => {
    if (stopped || sse) return;
    state('polling', 'reconnecting');
    void snapshot();
    sse = new EventSource(base + '/events?after=' + encodeURIComponent(cursor), {
      withCredentials: true,
    });
    for (const type of ['status', 'console', 'log'])
      sse.addEventListener(type, (event) => {
        try {
          if (!primary) message(type, JSON.parse((event as MessageEvent).data), 'sse');
        } catch {}
      });
    sse.onerror = () => {
      if (!primary) {
        state('polling', 'reconnecting');
        void snapshot();
      }
    };
  };
  const retry = (socket: WebSocket, code = 0) => {
    if (stopped || socket !== ws) return;
    clearTimeout(deadline);
    primary = false;
    ws = undefined;
    if (code === 4003) {
      denied();
      return;
    }
    fallback();
    const delay =
      Math.min(30000, 1000 * 2 ** Math.min(attempt++, 5)) + Math.floor(Math.random() * 500);
    reconnect = setTimeout(connect, delay);
  };
  const connect = () => {
    if (stopped) return;
    state(sse ? 'sse' : 'websocket', 'connecting');
    const socket = (ws = new WebSocket(
      base.replace('https:', 'wss:') + '/live?after=' + encodeURIComponent(cursor),
    ));
    let received = false;
    lastFrame = Date.now();
    deadline = setTimeout(() => {
      retry(socket);
      socket.close();
    }, 10000);
    socket.onmessage = (event) => {
      if (
        stopped ||
        socket !== ws ||
        typeof event.data !== 'string' ||
        event.data.length > 1024 * 1024
      )
        return;
      try {
        const value = JSON.parse(event.data);
        lastFrame = Date.now();
        if (!['status', 'console', 'log'].includes(value.type)) return;
        if (!received) {
          received = true;
          primary = true;
          attempt = 0;
          clearTimeout(deadline);
          sse?.close();
          sse = undefined;
        }
        message(value.type, value.data, 'websocket');
      } catch {}
    };
    socket.onerror = () => {};
    socket.onclose = (event) => retry(socket, event.code);
  };
  function stop() {
    stopped = true;
    clearTimeout(reconnect);
    clearTimeout(deadline);
    clearInterval(history);
    clearInterval(watchdog);
    ws?.close();
    sse?.close();
  }
  const history = setInterval(() => {
    if (!primary) void snapshot();
  }, 10000);
  const watchdog = setInterval(() => {
    if (ws && primary && Date.now() - lastFrame > 15000) {
      const stale = ws;
      retry(stale);
      stale.close();
    }
  }, 5000);
  void snapshot();
  connect();
  return stop;
}
