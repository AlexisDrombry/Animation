// Test du relais sans Cloudflare :  node relais/test.mjs
import assert from 'node:assert/strict';
import './fake-cf.js';
import { Room } from './worker.js';

const wait = (ms = 5) => new Promise(r => setTimeout(r, ms));
const inbox = c => { const box = []; c.onmessage = e => box.push(e.data === 'pong' ? 'pong' : JSON.parse(e.data)); c.onclose = e => box.push({ closed: e.code }); return box; };
const room = makeFakeRoom(Room);

// joueur seul : pas de régie
const p1 = (await room.connect('code=AB&role=player&cid=tel1')).c, b1 = inbox(p1);
p1.send(JSON.stringify({ t: 'hello' })); await wait();
assert.deepEqual(b1.pop(), { t: 'nohost' });
p1.send('ping'); await wait();
assert.equal(b1.pop(), 'pong');

// la régie arrive : on lui présente tel1
const h1 = (await room.connect('code=AB&role=host&key=K1')).c, bh = inbox(h1); await wait();
assert.deepEqual(bh.shift(), { from: 'tel1', d: { t: 'hello' } });

// aller-retour
p1.send(JSON.stringify({ t: 'buzz' })); await wait();
assert.deepEqual(bh.shift(), { from: 'tel1', d: { t: 'buzz' } });
h1.send(JSON.stringify({ to: 'tel1', d: { t: 'state', phase: 'x' } })); await wait();
assert.deepEqual(b1.pop(), { t: 'state', phase: 'x' });

// une autre régie avec une autre clé est refusée, la régie en place reste
const intrus = (await room.connect('code=AB&role=host&key=PIRATE')).c, bi = inbox(intrus); await wait();
assert.deepEqual(bi.pop(), { closed: 4003 });
assert.equal(h1.readyState, 1);

// le téléphone se reconnecte avec le même cid avant que l'ancienne connexion soit fermée : pas de « bye »
const p1b = (await room.connect('code=AB&role=player&cid=tel1')).c, b1b = inbox(p1b);
p1.close(); await wait();
assert.equal(bh.length, 0, 'aucun bye attendu');
p1b.close(); await wait();
assert.deepEqual(bh.shift(), { from: 'tel1', d: { t: 'bye' } });

// la même régie rouvre (rechargement de page) : l'ancienne est fermée, les joueurs prévenus puis présentés
const p2 = (await room.connect('code=AB&role=player&cid=tel2')).c, b2 = inbox(p2); await wait();
bh.length = 0;
const h2 = (await room.connect('code=AB&role=host&key=K1')).c, bh2 = inbox(h2); await wait(20);
assert.deepEqual(bh.pop(), { closed: 4000 });
assert.deepEqual(bh2.shift(), { from: 'tel2', d: { t: 'hello' } });
assert.equal(b2.length, 0, 'pas de nohost : une régie est toujours là');

// la régie part : les joueurs sont prévenus
h2.close(); await wait();
assert.deepEqual(b2.pop(), { t: 'nohost' });

// message falsifié : un joueur ne peut pas se faire passer pour un autre
const h3 = (await room.connect('code=AB&role=host&key=K1')).c, bh3 = inbox(h3); await wait(); bh3.length = 0;
p2.send('{"t":"buzz","from":"tel9"}'); await wait();
assert.deepEqual(bh3.pop(), { from: 'tel2', d: { t: 'buzz', from: 'tel9' } });

console.log('relais : tous les tests passent');
