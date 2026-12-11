const test = require('node:test');
const assert = require('node:assert');
const { PetLink, sanitize, PROTOCOL_VERSION } = require('../runtime/electron/pet-link');

const PORT = 48760;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('sanitize keeps a valid envelope and drops unknown kinds', () => {
  const ok = sanitize({ kind: 'say', from: 'abc', to: '*', text: '你好', name: '跳跳' });
  assert.strictEqual(ok.v, PROTOCOL_VERSION);
  assert.strictEqual(ok.kind, 'say');
  assert.strictEqual(ok.text, '你好');
  assert.strictEqual(ok.name, '跳跳');
  assert.strictEqual(sanitize({ kind: 'rm -rf', from: 'abc' }), null);
  assert.strictEqual(sanitize({ kind: 'say' }), null);       // 没有 from
  assert.strictEqual(sanitize(null), null);
});

test('sanitize clamps oversized text and caps fields', () => {
  const envelope = sanitize({ kind: 'say', from: 'a'.repeat(200), text: 'x'.repeat(2000) });
  assert.strictEqual(envelope.from.length, 64);
  assert.strictEqual(envelope.text.length, 500);
});

test('first peer brokers and the rest join', async () => {
  const a = new PetLink({ port: PORT, name: '跳跳' });
  a.start();
  await wait(200);
  assert.strictEqual(a.role, 'broker');
  const b = new PetLink({ port: PORT, name: '云朵' });
  b.start();
  await wait(400);
  assert.strictEqual(b.role, 'guest');
  a.stop();
  b.stop();
});

test('broadcast reaches every peer, directed message reaches only one', async () => {
  const a = new PetLink({ port: PORT + 1, name: '跳跳' });
  const b = new PetLink({ port: PORT + 1, name: '云朵' });
  const c = new PetLink({ port: PORT + 1, name: '大盘' });
  a.start();
  await wait(200);
  b.start();
  await wait(250);
  c.start();
  await wait(450);

  const inboxB = [];
  const inboxC = [];
  b.on('message', (m) => inboxB.push(m.text));
  c.on('message', (m) => inboxC.push(m.text));

  a.send({ to: '*', kind: 'say', text: '一起玩吗' });
  await wait(350);
  assert.deepStrictEqual(inboxB, ['一起玩吗']);
  assert.deepStrictEqual(inboxC, ['一起玩吗']);

  a.send({ to: b.selfId, kind: 'invite', text: '只给云朵' });
  await wait(350);
  assert.deepStrictEqual(inboxB, ['一起玩吗', '只给云朵']);
  assert.deepStrictEqual(inboxC, ['一起玩吗']);

  a.stop();
  b.stop();
  c.stop();
});

test('new peers discover the ones already on the bus', async () => {
  const a = new PetLink({ port: PORT + 2, name: '跳跳' });
  const b = new PetLink({ port: PORT + 2, name: '云朵' });
  a.start();
  await wait(200);
  b.start();
  await wait(450);
  const names = (link) => link.status.peers.map((p) => p.name).sort();
  assert.deepStrictEqual(names(b), ['跳跳']);
  assert.deepStrictEqual(names(a), ['云朵']);
  a.stop();
  b.stop();
});

test('stop() releases the port so the next instance can broker again', async () => {
  const first = new PetLink({ port: PORT + 3, name: '一号' });
  first.start();
  await wait(200);
  first.stop();
  await wait(200);
  const second = new PetLink({ port: PORT + 3, name: '二号' });
  second.start();
  await wait(300);
  assert.strictEqual(second.role, 'broker');
  second.stop();
});
