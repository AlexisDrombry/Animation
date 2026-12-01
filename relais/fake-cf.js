/* Imitation minimale de l'environnement Cloudflare (Durable Object + WebSocket) pour tester le relais
   sans le déployer : dans Node (test.mjs) et dans le navigateur (FakeRelaySocket remplace WebSocket). */
(() => {
  const G = globalThis;
  class Side {
    constructor() { this.readyState = 1; this.peer = null; this.ls = {}; }
    send(m) { if (this.readyState !== 1) throw new Error('closed'); const p = this.peer; setTimeout(() => p.readyState === 1 && p._msg(m), 0); }
    close(code = 1000) { if (this.readyState !== 1) return; this.readyState = 3; const p = this.peer; p.readyState = 3; setTimeout(() => { p._close(code); this._close(code); }, 0); }
  }
  G.WebSocketPair = function () { const a = new Side(), b = new Side(); a.peer = b; b.peer = a; return { 0: a, 1: b }; };
  G.WebSocketRequestResponsePair = function (req, res) { this.req = req; this.res = res; };

  G.makeFakeRoom = RoomClass => {
    const socks = [], store = new Map(); let auto = null;
    const state = {
      setWebSocketAutoResponse(p) { auto = p; },
      acceptWebSocket(ws, tags) {
        ws.tags = tags; socks.push(ws);
        ws._msg = m => { if (auto && m === auto.req) return ws.send(auto.res); room.webSocketMessage(ws, m); };
        ws._close = () => { const i = socks.indexOf(ws); if (i >= 0) { socks.splice(i, 1); room.webSocketClose(ws); } };
      },
      getWebSockets(tag) { return socks.filter(w => !tag || w.tags.includes(tag)); },
      getTags(ws) { return ws.tags; },
      storage: { async get(k) { return store.get(k); }, async put(k, v) { store.set(k, v); } }
    };
    const room = new RoomClass(state);
    room.sockets = socks; // côté serveur, pour que les tests puissent couper une connexion
    // ouvre une connexion cliente ; renvoie le côté client (send/close, onmessage/onclose à brancher)
    room.connect = async query => {
      const pair = new G.WebSocketPair();
      // Response refuse le statut 101 hors Cloudflare : on le remplace le temps de l'appel
      const realPair = G.WebSocketPair, realRes = G.Response;
      G.WebSocketPair = function () { return pair; };
      G.Response = function (body, init) { this.status = (init && init.status) || 200; };
      const res = await room.fetch({ url: 'https://relais.test/ws?' + query });
      G.WebSocketPair = realPair; G.Response = realRes;
      const c = pair[0];
      c._msg = m => c.onmessage && c.onmessage({ data: m });
      c._close = code => c.onclose && c.onclose({ code });
      return { res, c };
    };
    return room;
  };

  // Navigateur : un faux WebSocket branché sur un salon en mémoire (window.__room)
  if (typeof window !== 'undefined') {
    G.FakeRelaySocket = class {
      constructor(url) {
        this.readyState = 0; this.url = url;
        G.__room.connect(url.split('?')[1]).then(({ c }) => {
          this.c = c;
          c.onmessage = e => this.onmessage && this.onmessage(e);
          c.onclose = e => { this.readyState = 3; this.onclose && this.onclose(e); };
          if (c.readyState !== 1) return;
          this.readyState = 1; this.onopen && this.onopen();
        });
      }
      send(m) { this.c.send(m); }
      close() { this.c && this.c.close(); }
    };
  }
})();
