import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { WebSocket } from 'ws';

test('room listing returns all rooms for admins and only joined rooms for other users', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'chat-rooms-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));

  const server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    env: { ...process.env, PORT: String(port), CHAT_DATA_FILE: join(directory, 'chat.json') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (server.exitCode === null) {
      server.kill('SIGTERM');
      await once(server, 'exit');
    }
  });
  const base = `http://127.0.0.1:${port}`;
  let output = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server did not start: ${output}`)), 10000);
    server.stdout.on('data', chunk => {
      output += chunk;
      if (output.includes('Chat server listening')) { clearTimeout(timer); resolve(); }
    });
    server.stderr.on('data', chunk => { output += chunk; });
    server.once('error', error => { clearTimeout(timer); reject(error); });
    server.once('exit', code => { clearTimeout(timer); reject(new Error(`Server exited (${code}): ${output}`)); });
  });
  const post = async (path, body) => {
    const response = await fetch(base + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.ok(response.ok, `POST ${path}: ${response.status}`);
    return response.json();
  };
  const admin = await post('/api/login', { username: 'Admin', avatar: 'gorilla' });
  assert.equal(admin.avatar, 'gorilla');
  const alice = await post('/api/login', { username: 'Alice', avatar: 'boar' });
  assert.equal(alice.avatar, 'boar');
  assert.equal((await post('/api/login', { username: 'Alice', avatar: 'capybara' })).avatar, 'capybara');
  const bob = await post('/api/login', { username: 'Bob' });
  assert.equal(bob.avatar, 'boar');
  const updatedAvatar = await fetch(`${base}/api/users/${bob.id}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ avatar: 'panda' }),
  });
  assert.equal(updatedAvatar.status, 200);
  assert.equal((await updatedAvatar.json()).avatar, 'panda');
  assert.equal((await post('/api/login', { username: 'Bob' })).avatar, 'panda');
  const invalidAvatar = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'Invalid', avatar: 'https://example.com/avatar.png' }),
  });
  assert.equal(invalidAvatar.status, 400);
  const first = await post('/api/rooms', { name: 'Alice room', adminId: admin.id });
  const second = await post('/api/rooms', { name: 'Bob room', adminId: admin.id });
  assert.equal(first.createdByAdminId, admin.id);
  const nonCreatorAdd = await fetch(`${base}/api/rooms/${first.id}/join`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ adminId: bob.id, userId: alice.id }),
  });
  assert.equal(nonCreatorAdd.status, 403);
  const added = await post(`/api/rooms/${first.id}/join`, { adminId: admin.id, userId: alice.id });
  assert.ok(added.participantIds.includes(alice.id));
  await post(`/api/rooms/${first.id}/join`, { userId: alice.id });
  await post(`/api/rooms/${second.id}/join`, { userId: bob.id });
  const list = async user => {
    const response = await fetch(`${base}/api/rooms?userId=${user.id}`);
    assert.equal(response.status, 200);
    return (await response.json()).map(room => room.id);
  };
  assert.deepEqual(await list(alice), [first.id]);
  assert.deepEqual(await list(bob), [second.id]);
  assert.deepEqual(await list(admin), [first.id, second.id]);
  assert.equal((await fetch(`${base}/api/rooms`)).status, 400);
  assert.equal((await fetch(`${base}/api/rooms?userId=unknown`)).status, 404);

  const connect = async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/chat`);
    t.after(() => socket.terminate());
    await once(socket, 'open');
    return socket;
  };
  const receive = (socket, type) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('message', onMessage);
      reject(new Error(`Timed out waiting for ${type}`));
    }, 5000);
    const onMessage = data => {
      const event = JSON.parse(data.toString());
      if (event.type !== type) return;
      clearTimeout(timer);
      socket.off('message', onMessage);
      resolve(event);
    };
    socket.on('message', onMessage);
  });
  const adminSocket = await connect();
  const joined = receive(adminSocket, 'joined');
  adminSocket.send(JSON.stringify({ type: 'join', userId: admin.id, roomId: first.id }));
  assert.equal((await joined).roomId, first.id);

  const aliceSocket = await connect();
  const aliceJoined = receive(aliceSocket, 'joined');
  aliceSocket.send(JSON.stringify({ type: 'join', userId: alice.id, roomId: first.id }));
  await aliceJoined;
  const delivered = receive(aliceSocket, 'message');
  adminSocket.send(JSON.stringify({ type: 'message', text: 'Hello from admin' }));
  assert.equal((await delivered).message.text, 'Hello from admin');

  const historyResponse = await fetch(`${base}/api/rooms/${first.id}/messages?userId=${admin.id}`);
  assert.equal(historyResponse.status, 200);
  assert.equal((await historyResponse.json())[0].text, 'Hello from admin');
  const adminHttpMessage = await post(`/api/rooms/${first.id}/messages`, { userId: admin.id, text: 'HTTP message' });
  assert.equal(adminHttpMessage.text, 'HTTP message');
  const rooms = await (await fetch(`${base}/api/rooms?userId=${admin.id}`)).json();
  assert.ok(!rooms.find(room => room.id === first.id).participantIds.includes(admin.id));

  const nonMemberResponse = await fetch(`${base}/api/rooms/${first.id}/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userId: bob.id, text: 'Not a member' }),
  });
  assert.equal(nonMemberResponse.status, 403);
  const bobSocket = await connect();
  const rejected = receive(bobSocket, 'error');
  bobSocket.send(JSON.stringify({ type: 'join', userId: bob.id, roomId: first.id }));
  assert.match((await rejected).error, /join the room/);

  const banned = receive(adminSocket, 'banned');
  await post('/api/bans', { adminId: admin.id, username: admin.username, roomId: first.id });
  await banned;
  assert.equal((await fetch(`${base}/api/rooms/${first.id}/messages?userId=${admin.id}`)).status, 403);
  const bannedResponse = await fetch(`${base}/api/rooms/${first.id}/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userId: admin.id, text: 'Banned' }),
  });
  assert.equal(bannedResponse.status, 403);
  const bannedSocket = await connect();
  const bannedJoin = receive(bannedSocket, 'error');
  bannedSocket.send(JSON.stringify({ type: 'join', userId: admin.id, roomId: first.id }));
  assert.match((await bannedJoin).error, /banned/);

});
