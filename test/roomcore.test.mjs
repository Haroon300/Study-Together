import { RoomHost, newRoomId, token } from '../public/js/roomcore.mjs';
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
const mk = () => { const c = { open: true, out: [], send(m) { this.out.push(structuredClone(m)); }, close() { this.open = false; } }; return c; };
const last = (c, t) => [...c.out].reverse().find((m) => m.t === t);
const id = newRoomId(); const ownerTok = token(24);
const h = new RoomHost({ id, name: 'T', ownerToken: ownerTok });
const o = mk(), a = mk(), b = mk();
h.receive(o, { t: 'hello', token: ownerTok, name: 'Owner' });
h.receive(a, { t: 'hello', name: 'Ann' });
const w = last(a, 'welcome'); ok(w && w.token, 'welcome');
ok(last(o, 'welcome').ownerId === last(o, 'welcome').me.id, 'owner id');
const pid = h.pages[0].id;
h.receive(a, { t: 'op', ops: [{ k: 'add', page: pid, obj: { id: 'abcd1', type: 'shape', shape: 'rect', x: 1, y: 2, w: 10, h: 10 } }] });
ok(last(o, 'op') && h.pages[0].objects.length === 1, 'op synced');
h.receive(a, { t: 'lockBoard', value: true }); ok(last(a, 'notice'), 'non-owner cannot lock');
h.receive(o, { t: 'lockBoard', value: true });
h.receive(a, { t: 'op', ops: [{ k: 'add', page: pid, obj: { id: 'abcd2', type: 'shape', x: 1, y: 2 } }] });
ok(last(a, 'reject') && h.pages[0].objects.length === 1, 'locked board rejects');
h.receive(o, { t: 'lockBoard', value: false });
// upload + getfile
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2]);
h.receive(a, { t: 'upload', rid: 1, name: 'x.png', purpose: 'board', data: png });
const up = last(a, 'uploaded'); ok(up && up.image && up.url.startsWith('/files/' + id), 'upload ok');
h.receive(a, { t: 'upload', rid: 2, name: 'x.svg', purpose: 'board', data: new Uint8Array(20).fill(60) }); ok(last(a, 'uploadErr'), 'bad type rejected');
h.receive(b, { t: 'hello', name: 'Bob' }); // second guest
h.receive(b, { t: 'getfile', rid: 3, url: up.url }); ok(last(b, 'file') && last(b, 'file').data.length === png.length, 'getfile');
h.receive(a, { t: 'op', ops: [{ k: 'add', page: pid, obj: { id: 'img01', type: 'image', src: up.url, x: 0, y: 0, w: 5, h: 5 } }] });
ok(h.pages[0].objects.length === 2, 'image obj via server file');
h.receive(a, { t: 'op', ops: [{ k: 'add', page: pid, obj: { id: 'img02', type: 'image', src: 'https://evil/x.png', x: 0, y: 0 } }] });
ok(h.pages[0].objects.length === 2, 'external image src rejected');
h.receive(a, { t: 'chat', text: 'hi' }); ok(last(o, 'chat').m.text === 'hi', 'chat');
// persistence roundtrip
const r = RoomHost.restore(structuredClone(h.serialize()), {});
ok(r.pages[0].objects.length === 2 && r.files.size === 1 && r.chat.length === 1, 'restore');
const a2 = mk(); r.receive(a2, { t: 'hello', token: w.token, name: 'Ann' });
ok(last(a2, 'welcome') && last(a2, 'welcome').me.id === w.me.id, 'rejoin with token after restore');
const o2 = mk(); r.receive(o2, { t: 'hello', token: ownerTok }); ok(last(o2, 'welcome').me.owner, 'owner after restore');
// kick + ban
h.receive(o, { t: 'kick', id: w.me.id }); ok(last(a, 'kicked'), 'kick');
const a3 = mk(); h.receive(a3, { t: 'hello', token: w.token }); ok(last(a3, 'error') && last(a3, 'error').code === 'banned', 'banned');
h.receive(o, { t: 'lockRoom', value: true }); const c = mk(); h.receive(c, { t: 'hello', name: 'C' }); ok(last(c, 'error').code === 'locked', 'room locked');
h.receive(o, { t: 'closeRoom' }); ok(last(b, 'closed') && h.destroyed, 'close');
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
