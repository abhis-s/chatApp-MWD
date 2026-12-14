import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { Ban } from '../shared/Ban.js';
import { Message } from '../shared/Message.js';
import { Room } from '../shared/Room.js';
import { User } from '../shared/User.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

async function startTestServer(dataPath: string): Promise<{ base: string; port: number }> {
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const address = listener.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise<void>((resolve, reject) =>
    listener.close((error) => (error ? reject(error) : resolve()))
  );

  const server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    env: { ...process.env, PORT: String(port), CHAT_DATA_FILE: dataPath },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  cleanups.push(async () => {
    if (server.exitCode === null) {
      server.kill('SIGTERM');
      await once(server, 'exit');
    }
  });

  const base = `http://127.0.0.1:${port}`;
  let output = '';
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server did not start: ${output}`)), 10000);
    server.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.includes('Chat server listening')) {
        clearTimeout(timer);
        resolve();
      }
    });
    server.stderr.on('data', (chunk) => {
      output += chunk;
    });
    server.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    server.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited (${code}): ${output}`));
    });
  });

  return { base, port };
}

function runAddAdmin(dataPath: string, ...args: string[]): void {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'server/add-admin.ts', ...args],
    { env: { ...process.env, CHAT_DATA_FILE: dataPath }, encoding: 'utf8' }
  );
  expect(result.status, result.stderr).toBe(0);
}

async function createTempDataPath(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  return join(directory, 'chat.json');
}

describe('server HTTP and WebSocket API', () => {
  it('enforces room visibility, moderation, global bans, and unbans', async () => {
    const dataPath = await createTempDataPath('chat-rooms-test-');
    runAddAdmin(dataPath, 'Admin', 'admin-secret');
    const { base, port } = await startTestServer(dataPath);

    const post = async (path: string, body: object) => {
      const response = await fetch(base + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.ok, `POST ${path}: ${response.status}`).toBe(true);
      return response.json();
    };

    const admin = User.fromJSON(await post('/api/login', { username: 'Admin', password: 'admin-secret' }));
    const alice = User.fromJSON(await post('/api/login', { username: 'Alice' }));
    const bob = User.fromJSON(await post('/api/login', { username: 'Bob' }));
    expect(admin.isAdmin()).toBe(true);
    expect(alice.isAdmin()).toBe(false);

    const first = Room.fromJSON(await post('/api/rooms', { name: 'Alice room', adminId: admin.id }));
    const second = Room.fromJSON(await post('/api/rooms', { name: 'Bob room', adminId: admin.id }));
    await post(`/api/rooms/${first.id}/join`, { userId: alice.id });
    await post(`/api/rooms/${second.id}/join`, { userId: bob.id });

    const list = async (user: User) => {
      const response = await fetch(`${base}/api/rooms?userId=${user.id}`);
      expect(response.status).toBe(200);
      return ((await response.json()) as Record<string, unknown>[]).map((room) => Room.fromJSON(room).id);
    };
    expect(await list(alice)).toEqual(['general', first.id]);
    expect(await list(bob)).toEqual(['general', second.id]);
    expect(await list(admin)).toEqual(['general', first.id, second.id]);
    expect((await fetch(`${base}/api/rooms`)).status).toBe(400);
    expect((await fetch(`${base}/api/rooms?userId=unknown`)).status).toBe(404);

    const connect = async () => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/chat`);
      cleanups.push(() => {
        socket.terminate();
      });
      await once(socket, 'open');
      return socket;
    };
    const receive = <T = Record<string, any>>(socket: WebSocket, type: string) =>
      new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          socket.off('message', onMessage);
          reject(new Error(`Timed out waiting for ${type}`));
        }, 5000);
        const onMessage = (data: WebSocket.RawData) => {
          const event = JSON.parse(data.toString());
          if (event.type !== type) return;
          clearTimeout(timer);
          socket.off('message', onMessage);
          resolve(event as T);
        };
        socket.on('message', onMessage);
      });

    const adminSocket = await connect();
    const joined = receive<{ roomId: string }>(adminSocket, 'joined');
    adminSocket.send(JSON.stringify({ type: 'join', userId: admin.id, roomId: first.id }));
    expect((await joined).roomId).toBe(first.id);

    const aliceSocket = await connect();
    const aliceJoined = receive(aliceSocket, 'joined');
    aliceSocket.send(JSON.stringify({ type: 'join', userId: alice.id, roomId: first.id }));
    await aliceJoined;

    const delivered = receive<{ message: Record<string, unknown> }>(aliceSocket, 'message');
    adminSocket.send(JSON.stringify({ type: 'message', text: 'Hello from admin' }));
    const deliveredMessage = Message.fromJSON((await delivered).message);
    expect(deliveredMessage.text).toBe('Hello from admin');

    const historyResponse = await fetch(`${base}/api/rooms/${first.id}/messages?userId=${admin.id}`);
    expect(historyResponse.status).toBe(200);
    const history = ((await historyResponse.json()) as Record<string, unknown>[]).map(Message.fromJSON);
    expect(history[0].text).toBe('Hello from admin');

    const adminHttpMessage = Message.fromJSON(
      await post(`/api/rooms/${first.id}/messages`, { userId: admin.id, text: 'HTTP message' })
    );
    expect(adminHttpMessage.text).toBe('HTTP message');

    const adminRooms = ((await (await fetch(`${base}/api/rooms?userId=${admin.id}`)).json()) as Record<string, unknown>[]).map(
      Room.fromJSON
    );
    expect(adminRooms.find((room) => room.id === first.id)?.hasParticipant(admin.id)).toBe(false);

    const nonMemberResponse = await fetch(`${base}/api/rooms/${first.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: bob.id, text: 'Not a member' }),
    });
    expect(nonMemberResponse.status).toBe(403);

    const bobSocket = await connect();
    const rejected = receive<{ error: string }>(bobSocket, 'error');
    bobSocket.send(JSON.stringify({ type: 'join', userId: bob.id, roomId: first.id }));
    expect((await rejected).error).toMatch(/join the room/);

    const selfBanAttempt = await fetch(`${base}/api/bans`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ adminId: admin.id, username: admin.username, roomId: first.id }),
    });
    expect(selfBanAttempt.status).toBe(403);

    const banned = receive<{ ban: Record<string, unknown> }>(aliceSocket, 'banned');
    const createdBan = Ban.fromJSON(
      await post('/api/bans', { adminId: admin.id, username: alice.username, roomId: first.id, reason: 'Spam' })
    );
    const bannedEvent = await banned;
    expect('username' in bannedEvent.ban).toBe(false);
    expect(bannedEvent.ban['banId']).toBe(createdBan.id);

    expect((await fetch(`${base}/api/rooms/${first.id}/messages?userId=${alice.id}`)).status).toBe(403);
    const bannedResponse = await fetch(`${base}/api/rooms/${first.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: alice.id, text: 'Banned' }),
    });
    expect(bannedResponse.status).toBe(403);

    const bannedSocket = await connect();
    const bannedJoin = receive<{ error: string }>(bannedSocket, 'error');
    bannedSocket.send(JSON.stringify({ type: 'join', userId: alice.id, roomId: first.id }));
    expect((await bannedJoin).error).toMatch(/banned/);

    const activeIds = await (await fetch(`${base}/api/bans/active?ids=${createdBan.id},missing-ban`)).json();
    expect(activeIds).toEqual([createdBan.id]);

    expect((await fetch(`${base}/api/bans/${createdBan.id}?adminId=${bob.id}`, { method: 'DELETE' })).status).toBe(403);
    const unbanRes = await fetch(`${base}/api/bans/${createdBan.id}?adminId=${admin.id}`, { method: 'DELETE' });
    expect(unbanRes.status).toBe(200);
    expect(await (await fetch(`${base}/api/bans/active?ids=${createdBan.id}`)).json()).toEqual([]);

    await post(`/api/rooms/${first.id}/join`, { userId: alice.id });
    expect((await fetch(`${base}/api/rooms/${first.id}/messages?userId=${alice.id}`)).status).toBe(200);

    // Global ban should drop active WebSockets and block login/rooms until unbanned.
    const bobLiveSocket = await connect();
    const bobJoined = receive(bobLiveSocket, 'joined');
    bobLiveSocket.send(JSON.stringify({ type: 'join', userId: bob.id, roomId: 'general' }));
    await bobJoined;

    const bobBannedEvent = receive(bobLiveSocket, 'banned');
    const bobClosed = once(bobLiveSocket, 'close');
    const globalBan = Ban.fromJSON(
      await post('/api/bans', { adminId: admin.id, username: bob.username, roomId: 'GLOBAL', reason: 'Trolling' })
    );
    await bobBannedEvent;
    await bobClosed;

    const blockedLogin = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: bob.username }),
    });
    expect(blockedLogin.status).toBe(403);
    expect((await blockedLogin.json()).error).toMatch(/globally banned/i);
    expect((await fetch(`${base}/api/rooms?userId=${bob.id}`)).status).toBe(403);

    expect((await fetch(`${base}/api/bans/${globalBan.id}?adminId=${admin.id}`, { method: 'DELETE' })).status).toBe(200);
    const unblockedLogin = await post('/api/login', { username: bob.username });
    expect(unblockedLogin.id).toBe(bob.id);
    expect((await fetch(`${base}/api/rooms?userId=${bob.id}`)).status).toBe(200);
  });

  it('updates user avatars via PATCH /api/users/:userId and broadcasts presence', async () => {
    const dataPath = await createTempDataPath('chat-avatar-test-');
    const { base, port } = await startTestServer(dataPath);

    const alice = User.fromJSON(
      await (
        await fetch(`${base}/api/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username: 'Alice' }),
        })
      ).json()
    );

    const socket = new WebSocket(`ws://127.0.0.1:${port}/chat`);
    cleanups.push(() => {
      socket.terminate();
    });
    await once(socket, 'open');
    const joined = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for joined')), 5000);
      socket.on('message', (raw) => {
        if (JSON.parse(raw.toString()).type === 'joined') {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    socket.send(JSON.stringify({ type: 'join', userId: alice.id, roomId: 'general' }));
    await joined;

    const presenceAfterPatch = new Promise<{ participantIds: string[] }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for presence update')), 5000);
      socket.on('message', (raw) => {
        const event = JSON.parse(raw.toString());
        if (event.type === 'participants') {
          clearTimeout(timer);
          resolve(event);
        }
      });
    });

    const patchRes = await fetch(`${base}/api/users/${alice.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ avatar: 'fox' }),
    });
    expect(patchRes.status).toBe(200);
    const updatedUser = User.fromJSON(await patchRes.json());
    expect(updatedUser.avatar).toBe('fox');
    expect((await presenceAfterPatch).participantIds).toContain(alice.id);

    const users = ((await (await fetch(`${base}/api/users`)).json()) as Record<string, unknown>[]).map(User.fromJSON);
    expect(users.find((u) => u.id === alice.id)?.avatar).toBe('fox');

    const invalidPatch = await fetch(`${base}/api/users/${alice.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ avatar: '   ' }),
    });
    expect(invalidPatch.status).toBe(400);

    const missingPatch = await fetch(`${base}/api/users/unknown-id`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ avatar: 'panda' }),
    });
    expect(missingPatch.status).toBe(404);
  });

  it('add-admin CLI creates password-protected admins and rejects unconfigured admins', async () => {
    const dataPath = await createTempDataPath('chat-admin-auth-test-');
    await writeFile(
      dataPath,
      JSON.stringify({
        users: [{ id: 'legacy-admin', username: 'LegacyAdmin', avatar: 'default', isOnline: false, role: 'admin' }],
        rooms: [],
        messages: [],
        bans: [],
      })
    );
    const { base } = await startTestServer(dataPath);

    const legacyAttempt = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'LegacyAdmin' }),
    });
    expect(legacyAttempt.status).toBe(403);

    runAddAdmin(dataPath, 'Boss', 'super-secret');

    const missingPw = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'Boss' }),
    });
    expect(missingPw.status).toBe(401);
    expect((await missingPw.json()).requiresPassword).toBe(true);

    const wrongPw = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'Boss', password: 'wrong' }),
    });
    expect(wrongPw.status).toBe(401);

    const okLogin = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'Boss', password: 'super-secret' }),
    });
    expect(okLogin.status).toBe(200);
    const boss = await okLogin.json();
    expect(boss.role).toBe('admin');
    expect('passwordHash' in boss).toBe(false);

    // Promoting a regular user while the server is already running should take effect immediately.
    const aliceLogin = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'Alice' }),
    });
    expect((await aliceLogin.json()).role).toBe('user');

    runAddAdmin(dataPath, 'Alice', 'alice-pw');

    const aliceNeedsPw = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'Alice' }),
    });
    expect(aliceNeedsPw.status).toBe(401);

    const alicePromoted = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'Alice', password: 'alice-pw' }),
    });
    expect(alicePromoted.status).toBe(200);
    expect((await alicePromoted.json()).role).toBe('admin');

    const users = (await (await fetch(`${base}/api/users`)).json()) as Record<string, unknown>[];
    expect(users.every((user) => !('passwordHash' in user))).toBe(true);
  });

  it('creates default General room without admins, lets regular users leave, and blocks admins from leaving', async () => {
    const dataPath = await createTempDataPath('chat-default-general-');
    const { base, port } = await startTestServer(dataPath);

    const post = async (path: string, body: object) => {
      const response = await fetch(base + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.ok, `POST ${path}: ${response.status}`).toBe(true);
      return response.json();
    };

    const alice = User.fromJSON(await post('/api/login', { username: 'Alice' }));
    const bob = User.fromJSON(await post('/api/login', { username: 'Bob' }));
    expect(alice.isAdmin()).toBe(false);
    expect(bob.isAdmin()).toBe(false);

    const aliceRooms = ((await (await fetch(`${base}/api/rooms?userId=${alice.id}`)).json()) as Record<string, unknown>[]).map(
      Room.fromJSON
    );
    expect(aliceRooms).toHaveLength(1);
    expect(aliceRooms[0].id).toBe('general');
    expect(aliceRooms[0].name).toBe('General');
    expect(aliceRooms[0].hasParticipant(alice.id)).toBe(true);
    expect(aliceRooms[0].hasParticipant(bob.id)).toBe(true);

    // Regular users can chat in General immediately with no admin configured.
    const socket = new WebSocket(`ws://127.0.0.1:${port}/chat`);
    cleanups.push(() => {
      socket.terminate();
    });
    await once(socket, 'open');
    const joined = once(socket, 'message');
    socket.send(JSON.stringify({ type: 'join', userId: alice.id, roomId: 'general' }));
    expect(JSON.parse((await joined)[0].toString()).type).toBe('joined');

    const closed = once(socket, 'close');
    await post('/api/rooms/general/leave', { userId: alice.id });
    await closed;

    expect(await (await fetch(`${base}/api/rooms?userId=${alice.id}`)).json()).toEqual([]);
    // Logging back in should not force Alice back into General after she chose to leave.
    await post('/api/login', { username: 'Alice' });
    expect(await (await fetch(`${base}/api/rooms?userId=${alice.id}`)).json()).toEqual([]);

    // Rejoining General works explicitly by Room ID.
    await post('/api/rooms/general/join', { userId: alice.id });
    const rejoinedRooms = await (await fetch(`${base}/api/rooms?userId=${alice.id}`)).json();
    expect(rejoinedRooms.map((r: { id: string }) => r.id)).toEqual(['general']);

    // New admins created via CLI also join General by default and cannot leave rooms.
    runAddAdmin(dataPath, 'Boss', 'boss-secret');
    const boss = User.fromJSON(await post('/api/login', { username: 'Boss', password: 'boss-secret' }));
    const bossRooms = ((await (await fetch(`${base}/api/rooms?userId=${boss.id}`)).json()) as Record<string, unknown>[]).map(
      Room.fromJSON
    );
    expect(bossRooms.find((room) => room.id === 'general')?.hasParticipant(boss.id)).toBe(true);

    const adminLeaveRes = await fetch(`${base}/api/rooms/general/leave`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: boss.id }),
    });
    expect(adminLeaveRes.status).toBe(403);

    const bossRoomsAfter = ((await (await fetch(`${base}/api/rooms?userId=${boss.id}`)).json()) as Record<string, unknown>[]).map(
      Room.fromJSON
    );
    expect(bossRoomsAfter.find((room) => room.id === 'general')?.hasParticipant(boss.id)).toBe(true);
  });

  it('first login on an empty database creates a regular user, never an admin', async () => {
    const dataPath = await createTempDataPath('chat-no-auto-admin-');
    const { base } = await startTestServer(dataPath);
    const firstUser = User.fromJSON(
      await fetch(`${base}/api/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'FirstVisitor' }),
      }).then((r) => r.json())
    );
    expect(firstUser.isAdmin()).toBe(false);
  });
});
