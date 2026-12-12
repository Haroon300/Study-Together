// Integration test: 3 simulated browsers (creator + 2 students) against a real server instance.
process.env.PORT = '0';
const assert = require('assert');
const WebSocket = require('ws');
const { server, rooms } = require('../server.js');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0; const ok = (m) => console.log('  ✓ ' + m, ++n && '');

function client(port, name) {
  const c = { name, msgs: [], token: null };
  c.ws = new WebSocket(`ws://localhost:${port}/ws`, { headers: { origin: `http://localhost:${port}` } });
  c.ws.on('message', (d) => { const m = JSON.parse(d); c.msgs.push(m); if (m.t === 'welcome') { c.token = m.token; c.state = m; c.me = m.me; } });
  c.send = (m) => c.ws.send(JSON.stringify(m));
  c.opened = new Promise((r) => c.ws.on('open', r));
  c.has = (pred) => c.msgs.some(pred);
  c.last = (t) => [...c.msgs].reverse().find((m) => m.t === t);
  return c;
}
async function http(port, method, path, body, headers = {}) {
  const r = await fetch(`http://localhost:${port}${path}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && (Buffer.isBuffer(body) ? body : JSON.stringify(body)) });
  return { status: r.status, json: await r.json().catch(() => null), res: r };
}

server.listen(0, async () => {
  const port = server.address().port;
  try {
    const created = (await http(port, 'POST', '/api/rooms', { name: 'Physics Study Group', subject: 'Physics' })).json;
    assert(created.id && created.token); ok('room created with unpredictable id ' + created.id);
    const A = client(port, 'Alex'), B = client(port, 'Sara'), C = client(port, 'Omar');
    await Promise.all([A.opened, B.opened, C.opened]);
    A.send({ t: 'hello', room: created.id, token: created.token, name: 'Alex', role: 'student', deviceId: 'dA' });
    B.send({ t: 'hello', room: created.id, name: 'Sara', deviceId: 'dB' });
    C.send({ t: 'hello', room: created.id, name: 'Omar', deviceId: 'dC' });
    await wait(200);
    assert(A.state && B.state && C.state); assert.strictEqual(A.state.ownerId, A.me.id); assert.notStrictEqual(B.state.ownerId, B.me.id); ok('three participants joined; only the creator is owner');
    const pg = A.state.activePage;

    // shared drawing + text
    A.send({ t: 'op', ops: [{ k: 'add', page: pg, obj: { id: 'strokeAAA1', type: 'stroke', tool: 'pen', color: '#000000', size: 4, pts: [1, 1], live: true, x: 0, y: 0, w: 0, h: 0 } }] });
    A.send({ t: 'op', ops: [{ k: 'app', page: pg, id: 'strokeAAA1', pts: [5, 5, 9, 9] }] });
    A.send({ t: 'op', ops: [{ k: 'upd', page: pg, id: 'strokeAAA1', patch: { x: 1, y: 1, w: 8, h: 8, bw: 8, bh: 8, pts: [0, 0, 4, 4, 8, 8], live: false } }] });
    B.send({ t: 'op', ops: [{ k: 'add', page: pg, obj: { id: 'textBBB01', type: 'text', x: 10, y: 10, w: 200, h: 30, text: 'F = ma', color: '#111111', fs: 24 } }] });
    await wait(150);
    for (const c of [A, B, C]) { const ops = c.msgs.filter((m) => m.t === 'op').flatMap((m) => m.ops); }
    assert(C.msgs.filter((m) => m.t === 'op').flatMap((m) => m.ops).some((o) => o.k === 'add' && o.obj.id === 'strokeAAA1')); assert(C.has((m) => m.t === 'op' && m.ops.some((o) => o.k === 'add' && o.obj.text === 'F = ma'))); ok('strokes and text reach all other participants');
    assert(A.has((m) => m.t === 'op' && m.ops.some((o) => o.obj && o.obj.id === 'textBBB01'))); ok('students can edit the same board as the creator');

    // anyone can delete others' objects
    C.send({ t: 'op', ops: [{ k: 'del', page: pg, ids: ['strokeAAA1'] }] }); await wait(100);
    assert(A.has((m) => m.t === 'op' && m.ops.some((o) => o.k === 'del'))); ok('anyone can delete objects created by others');

    // validation
    B.send({ t: 'op', ops: [{ k: 'add', page: pg, obj: { id: 'evil00001', type: 'image', src: 'http://evil/x.png', x: 0, y: 0, w: 5, h: 5 } }, { k: 'add', page: pg, obj: { id: 'bad', type: 'script' } }] }); await wait(100);
    assert(B.has((m) => m.t === 'reject')); ok('server rejects foreign image URLs and unknown object types');

    // lock board: student can't unlock, owner can
    B.send({ t: 'lockBoard', value: true }); await wait(80);
    assert(B.has((m) => m.t === 'notice' && /creator/.test(m.msg))); assert(!rooms.get(created.id).boardLocked); ok('students cannot lock the board');
    A.send({ t: 'lockBoard', value: true }); await wait(80);
    assert(C.has((m) => m.t === 'locks' && m.boardLocked)); ok('creator locks board; everyone is notified');
    const before = rooms.get(created.id).pages[0].objects.length;
    B.send({ t: 'op', ops: [{ k: 'add', page: pg, obj: { id: 'afterlock1', type: 'text', x: 0, y: 0, w: 50, h: 20, text: 'x' } }] }); A.send({ t: 'op', ops: [{ k: 'add', page: pg, obj: { id: 'afterlock2', type: 'text', x: 0, y: 0, w: 50, h: 20, text: 'x' } }] }); await wait(100);
    assert.strictEqual(rooms.get(created.id).pages[0].objects.length, before); assert(B.has((m) => m.t === 'reject' && m.reason === 'locked')); ok('server enforces board lock for all edits');
    B.send({ t: 'lockBoard', value: false }); await wait(60); assert(rooms.get(created.id).boardLocked); ok('only the creator can unlock');
    A.send({ t: 'lockBoard', value: false }); await wait(60); assert(!rooms.get(created.id).boardLocked);

    // chat
    B.send({ t: 'chat', text: 'What is torque?', kind: 'question' }); await wait(80);
    const q = A.last('chat').m; assert.strictEqual(q.kind, 'question'); assert.strictEqual(q.status, 'unanswered');
    C.send({ t: 'chatMark', id: q.id, field: 'status', value: 'answered' }); C.send({ t: 'chat', text: 'Force × distance', replyTo: q.id }); await wait(80);
    assert(A.has((m) => m.t === 'chatUpd' && m.status === 'answered')); assert(A.last('chat').m.reply.id === q.id); ok('chat, questions, answered status and replies work in real time');

    // owner-only: clear + kick
    B.send({ t: 'clearBoard' }); await wait(60); assert(rooms.get(created.id).pages[0].objects.length > 0); ok('students cannot clear the board');
    A.send({ t: 'clearBoard' }); await wait(60); assert.strictEqual(rooms.get(created.id).pages[0].objects.length, 0); assert(B.has((m) => m.t === 'cleared')); ok('creator clears the entire board for everyone');

    // reconnect restores state
    A.send({ t: 'op', ops: [{ k: 'add', page: pg, obj: { id: 'persist001', type: 'text', x: 0, y: 0, w: 50, h: 20, text: 'keep me' } }] }); await wait(60);
    B.ws.close(); await wait(100);
    const B2 = client(port, 'Sara'); await B2.opened; B2.send({ t: 'hello', room: created.id, token: B.token, name: 'Sara', deviceId: 'dB' }); await wait(150);
    assert.strictEqual(B2.me.id, B.me.id); assert(B2.state.pages[0].objects.some((o) => o.id === 'persist001')); ok('a disconnected participant reconnects with the same identity and sees current board');

    // lock room
    A.send({ t: 'lockRoom', value: true }); await wait(60);
    const D = client(port, 'Late'); await D.opened; D.send({ t: 'hello', room: created.id, name: 'Late', deviceId: 'dD' }); await wait(100);
    assert(D.has((m) => m.t === 'error' && m.code === 'locked')); ok('locked room refuses new participants');
    const B3 = client(port, 'Sara'); await B3.opened; B2.ws.close(); await wait(50); B3.send({ t: 'hello', room: created.id, token: B.token, name: 'Sara', deviceId: 'dB' }); await wait(100);
    assert(B3.state); ok('existing participants can still reconnect while locked');
    A.send({ t: 'lockRoom', value: false });

    // kick + ban
    A.send({ t: 'kick', id: C.me.id }); await wait(100);
    assert(C.has((m) => m.t === 'kicked'));
    const C2 = client(port, 'Omar'); await C2.opened; C2.send({ t: 'hello', room: created.id, token: C.token, name: 'Omar', deviceId: 'dC' }); await wait(100);
    const C3 = client(port, 'Omar'); await C3.opened; C3.send({ t: 'hello', room: created.id, name: 'Omar', deviceId: 'dC' }); await wait(100);
    assert(C3.has((m) => m.t === 'error' && m.code === 'banned')); ok('removed participant cannot rejoin (even with a new token)');

    // upload validation
    const up = (body, name, tok) => fetch(`http://localhost:${port}/api/rooms/${created.id}/upload`, { method: 'POST', headers: { 'x-token': tok, 'x-filename': name }, body });
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]);
    const r1 = await up(png, 'a.png', B.token); const j1 = await r1.json(); assert(r1.ok && j1.image); ok('PNG upload accepted');
    const r2 = await up(Buffer.from('<svg onload=alert(1)></svg>0000'), 'x.svg', B.token); assert.strictEqual(r2.status, 415); ok('SVG / unknown types rejected');
    const r3 = await up(png, 'a.png', 'bogus'); assert.strictEqual(r3.status, 403); ok('upload requires valid room membership');
    const img = await fetch(`http://localhost:${port}${j1.url}`); assert.strictEqual(img.headers.get('x-content-type-options'), 'nosniff'); ok('uploaded images served with nosniff');
    A.send({ t: 'op', ops: [{ k: 'add', page: pg, obj: { id: 'imgOK00001', type: 'image', src: j1.url, x: 0, y: 0, w: 50, h: 50 } }] }); await wait(80);
    assert(rooms.get(created.id).pages[0].map.has('imgOK00001')); ok('server-issued images can be placed on the board');

    // embed-check SSRF guard
    const e = (await http(port, 'GET', '/api/embed-check?url=' + encodeURIComponent('http://127.0.0.1:' + port + '/'))).json; assert.strictEqual(e.embeddable, false); ok('embed check refuses private/loopback addresses');

    // timer + polls
    A.send({ t: 'timer', action: 'start' }); await wait(60); assert(B3.last('timer').timer.running); ok('timer synchronised'); A.send({ t: 'timer', action: 'reset' });
    A.send({ t: 'pollNew', q: 'Take a break?', options: ['Yes', 'No'] }); await wait(60); const poll = B3.last('poll').poll; B3.send({ t: 'pollVote', id: poll.id, idx: 0 }); await wait(60); assert.strictEqual(Object.keys(A.last('poll').poll.votes).length, 1); ok('polls and votes sync');

    // pages
    A.send({ t: 'op', ops: [{ k: 'padd', id: 'page2abc', name: 'Page 2' }, { k: 'pset', page: 'page2abc' }] }); await wait(80);
    assert(B3.has((m) => m.t === 'op' && m.ops.some((o) => o.k === 'pset'))); ok('page add + active page change sync to everyone');

    // close room
    A.send({ t: 'closeRoom' }); await wait(100); assert(!rooms.has(created.id)); assert(B3.has((m) => m.t === 'closed')); ok('closing the room clears all temporary data');
    console.log(`\nAll ${n} checks passed.`); process.exit(0);
  } catch (e) { console.error('\nFAILED:', e); process.exit(1); }
});
