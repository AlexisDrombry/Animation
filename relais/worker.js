/* Relais WebSocket AD Événements (Cloudflare Worker + Durable Object).
   Un « salon » par code de partie. La régie (role=host) y retrouve les téléphones et l'écran distant (role=player).
   Le relais ne connaît rien du jeu : il fait suivre les messages.
     joueur → régie : { from: cid, d: message }      régie → joueur : la régie envoie { to: cid, d: message }
   Messages techniques envoyés par le relais : {t:'hello'} (au nom d'un joueur, quand une régie arrive),
   {t:'bye'} (joueur parti), {t:'nohost'} (pas de régie connectée). Le texte 'ping' reçoit 'pong'. */

const MAX_PLAYER = 400000;  // joueur → régie : au plus une photo d'avatar (~300 Ko)
const MAX_HOST = 1000000;   // régie → joueurs : images de questions (1280 px) ; 1 Mo = limite Cloudflare
const KEY_TTL = 12 * 3600 * 1000; // une clé de régie inutilisée depuis 12 h peut être remplacée

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname !== '/ws') return new Response('Relais AD Événements : OK');
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('WebSocket attendu', { status: 426 });
    const code = clean(url.searchParams.get('code'), 12).toUpperCase();
    if (!code) return new Response('Code manquant', { status: 400 });
    return env.ROOM.get(env.ROOM.idFromName(code)).fetch(req);
  }
};

const clean = (s, n) => String(s || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, n);
const open = w => w.readyState === 1;
const tx = (w, obj) => { try { w.send(typeof obj === 'string' ? obj : JSON.stringify(obj)); } catch (e) {} };

export class Room {
  constructor(state) {
    this.state = state;
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }
  hosts(except) { return this.state.getWebSockets('host').filter(w => w !== except && open(w)); }
  players() { return this.state.getWebSockets().filter(w => (this.state.getTags(w)[0] || '').startsWith('p:')); }

  async fetch(req) {
    const url = new URL(req.url);
    const [client, server] = Object.values(new WebSocketPair());
    if (url.searchParams.get('role') === 'host') {
      const key = clean(url.searchParams.get('key'), 64);
      const saved = await this.state.storage.get('key');
      if (!key || (saved && saved.k !== key && Date.now() - saved.t < KEY_TTL)) {
        this.state.acceptWebSocket(server, ['refused']);
        server.close(4003, 'Code utilisé par une autre régie');
        return new Response(null, { status: 101, webSocket: client });
      }
      await this.state.storage.put('key', { k: key, t: Date.now() });
      for (const w of this.hosts()) w.close(4000, 'Régie ouverte ailleurs');
      this.state.acceptWebSocket(server, ['host']);
      // la nouvelle régie ne connaît pas encore les joueurs déjà là : on les lui présente
      for (const w of this.players()) if (open(w)) tx(server, { from: this.state.getTags(w)[0].slice(2), d: { t: 'hello' } });
    } else {
      const cid = clean(url.searchParams.get('cid'), 40);
      if (!cid) return new Response('cid manquant', { status: 400 });
      this.state.acceptWebSocket(server, ['p:' + cid]);
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, msg) {
    const tag = this.state.getTags(ws)[0];
    if (typeof msg !== 'string' || msg.length > (tag === 'host' ? MAX_HOST : MAX_PLAYER)) return;
    let m; try { m = JSON.parse(msg); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    if (tag === 'host') {
      if (typeof m.to !== 'string' || !m.d) return;
      const out = JSON.stringify(m.d);
      for (const w of this.state.getWebSockets('p:' + m.to)) tx(w, out);
    } else if (tag && tag.startsWith('p:')) {
      const hs = this.hosts();
      if (!hs.length) { if (m.t === 'hello') tx(ws, { t: 'nohost' }); return; }
      const out = JSON.stringify({ from: tag.slice(2), d: m });
      for (const h of hs) tx(h, out);
    }
  }

  webSocketClose(ws) { this.gone(ws); }
  webSocketError(ws) { this.gone(ws); }
  gone(ws) {
    const tag = this.state.getTags(ws)[0];
    if (tag === 'host') {
      if (!this.hosts(ws).length) for (const w of this.players()) if (open(w)) tx(w, { t: 'nohost' });
    } else if (tag && tag.startsWith('p:')) {
      // un téléphone qui s'est déjà reconnecté avec le même cid ne doit pas être déclaré parti
      if (this.state.getWebSockets(tag).some(w => w !== ws && open(w))) return;
      for (const h of this.hosts()) tx(h, { from: tag.slice(2), d: { t: 'bye' } });
    }
  }
}
