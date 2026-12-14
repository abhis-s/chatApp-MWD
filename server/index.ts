import express from 'express';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { User } from '../shared/User.js';
import { Room } from '../shared/Room.js';
import { Message } from '../shared/Message.js';
import { Ban } from '../shared/Ban.js';
import { ensureDefaultRoom, loadData, reloadUsersIfChanged, saveData, verifyPassword } from './store.js';

const data = loadData();
const app = express();
// Log each HTTP request's method, URL, response status and duration.
app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => console.log(`${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - start}ms`));
    next();
});
app.use(express.json());
const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/chat' });
type Connection = { user: User; room: Room };
const connections = new Map<WebSocket, Connection>();
const isUserOnline = (userId: string) => [...connections.values()].some(connection => connection.user.id === userId);
const save = () => saveData(data, isUserOnline);
if (ensureDefaultRoom(data).changed) save();
// Look up the user or room identified by a client request.
const findUser = (id: unknown) => data.users.find(user => user.id === id);
const findRoom = (id: unknown) => data.rooms.find(room => room.id === id);
// Check whether a global ban or a ban for this room applies to the user.
const findBan = (user: User, room: Room) => data.bans.find(ban => ban.isBanned(user.username, room.id));
// Check whether a global ban applies to a username.
const findGlobalBan = (username: string) => data.bans.find(ban => ban.roomId === 'GLOBAL' && ban.isBanned(username));
// Send a JSON event to every open WebSocket currently joined to this room.
function broadcast(room: Room, event: object): void {
    const payload = JSON.stringify(event);
    for (const [socket, connection] of connections) {
        if (connection.room.id === room.id && socket.readyState === WebSocket.OPEN) socket.send(payload);
    }
}
// Tell connected room members which user IDs currently have a connection to the room.
function presence(room: Room): void {
    const participantIds = [...new Set([...connections.values()].filter(c => c.room.id === room.id).map(c => c.user.id))];
    broadcast(room, { type: 'participants', roomId: room.id, participantIds });
}
// Remove a socket from its room and update presence, accounting for multiple connections per user.
function leave(socket: WebSocket): void {
    const connection = connections.get(socket);
    if (!connection) return;
    connections.delete(socket);
    const { user, room } = connection;
    user.setOnline([...connections.values()].some(c => c.user.id === user.id));
    presence(room);
}
// Create and save a message, then broadcast it to the room and return it to the caller.
function createMessage(user: User, room: Room, text: string): Message {
    const message = new Message(randomUUID(), room.id, user.id, user.username, user.avatar, text.trim());
    data.messages.push(message);
    save();
    broadcast(room, { type: 'message', message });
    return message;
}
// Accept only strings containing at least one non-whitespace character.
const validText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

// Find or create a standard user by username. Admins are managed via add-admin and always require a password.
app.post('/api/login', (req, res) => {
    const { username, password } = req.body ?? {};
    if (!validText(username)) { res.status(400).json({ error: 'username is required' }); return; }
    const trimmedUsername = username.trim();
    reloadUsersIfChanged(data, isUserOnline);
    let user = data.users.find(item => item.username.toLowerCase() === trimmedUsername.toLowerCase());
    if (user?.isAdmin()) {
        if (!user.passwordHash) {
            res.status(403).json({ error: 'Admin password is not configured. Run the add-admin CLI.' });
            return;
        }
        if (typeof password !== 'string' || password.trim().length === 0) {
            res.status(401).json({ error: 'Admin password is required', requiresPassword: true });
            return;
        }
        if (!verifyPassword(password, user.passwordHash)) {
            res.status(401).json({ error: 'Invalid admin password', requiresPassword: true });
            return;
        }
    }
    const globalBan = user?.isAdmin() ? undefined : findGlobalBan(trimmedUsername);
    if (globalBan) {
        res.status(403).json({
            error: `You are globally banned: ${globalBan.reason}`,
            ban: globalBan.toClientStorage(),
        });
        return;
    }
    if (!user) {
        user = new User(randomUUID(), trimmedUsername, 'default', false, 'user');
        data.users.push(user);
        const { room: defaultRoom } = ensureDefaultRoom(data);
        if (!findBan(user, defaultRoom)) defaultRoom.addParticipant(user.id);
        save();
    }
    res.json(user);
});
// Return all users, including their current online status.
app.get('/api/users', (_req, res) => res.json(data.users));
// Return which client-stored ban IDs are still active so browsers stay synced without leaking other users' bans.
app.get('/api/bans/active', (req, res) => {
    const raw = typeof req.query['ids'] === 'string' ? req.query['ids'] : '';
    const requestedIds = new Set(raw.split(',').map(id => id.trim()).filter(Boolean));
    res.json(data.bans.filter(ban => requestedIds.has(ban.id)).map(ban => ban.id));
});
// Update an existing user's avatar.
app.patch('/api/users/:userId', (req, res) => {
    const user = findUser(req.params.userId);
    if (!user) { res.status(404).json({ error: 'user not found' }); return; }
    if (!validText(req.body?.avatar)) { res.status(400).json({ error: 'avatar is required' }); return; }
    user.setAvatar(req.body.avatar.trim());
    save();
    for (const room of new Set([...connections.values()].filter(c => c.user.id === user.id).map(c => c.room))) {
        presence(room);
    }
    res.json(user);
});
// Admins can list all rooms, other users can list only their own rooms.
app.get('/api/rooms', (req, res) => {
    const userId = req.query['userId'];
    if (!validText(userId)) { res.status(400).json({ error: 'userId is required' }); return; }
    const user = findUser(userId);
    if (!user) { res.status(404).json({ error: 'user not found' }); return; }
    const globalBan = user.isAdmin() ? undefined : findGlobalBan(user.username);
    if (globalBan) {
        res.status(403).json({
            error: `You are globally banned: ${globalBan.reason}`,
            ban: globalBan.toClientStorage(),
        });
        return;
    }
    res.json(user.isAdmin() ? data.rooms : data.rooms.filter(room => room.hasParticipant(user.id)));
});
// Let an admin create a room with a non-empty name.
app.post('/api/rooms', (req, res) => {
    const { name, adminId } = req.body ?? {};
    const admin = findUser(adminId);
    if (!admin?.isAdmin()) { res.status(403).json({ error: 'admin required' }); return; }
    if (!validText(name)) { res.status(400).json({ error: 'name is required' }); return; }
    const room = new Room(randomUUID(), name.trim(), admin.id);
    data.rooms.push(room); save(); res.status(201).json(room);
});
// Add an existing user to a room and save their membership, unless they are banned.
app.post('/api/rooms/:roomId/join', (req, res) => {
    const room = findRoom(req.params.roomId);
    const user = findUser(req.body?.userId);
    if (!room || !user) { res.status(404).json({ error: 'room or user not found' }); return; }
    const activeBan = findBan(user, room);
    if (activeBan) { res.status(403).json({ error: 'user is banned from this room', ban: activeBan.toClientStorage() }); return; }
    if (room.addParticipant(user.id)) save();
    res.json(room);
});
// Remove a non-admin user from a room, close any active socket for that room, and save.
app.post('/api/rooms/:roomId/leave', (req, res) => {
    const room = findRoom(req.params.roomId);
    const user = findUser(req.body?.userId);
    if (!room || !user) { res.status(404).json({ error: 'room or user not found' }); return; }
    if (user.isAdmin()) { res.status(403).json({ error: 'admins cannot leave rooms' }); return; }
    if (room.removeParticipant(user.id)) save();
    for (const [socket, connection] of connections) {
        if (connection.user.id === user.id && connection.room.id === room.id) {
            leave(socket);
            socket.close(1000, 'Left room');
        }
    }
    res.json(room);
});
// Return saved messages to a non-banned room member or an admin.
app.get('/api/rooms/:roomId/messages', (req, res) => {
    const room = findRoom(req.params.roomId);
    const user = findUser(req.query['userId']);
    if (!room || !user) { res.status(404).json({ error: 'room or user not found' }); return; }
    if (findBan(user, room) || (!room.hasParticipant(user.id) && !user.isAdmin())) { res.status(403).json({ error: 'room membership or admin required and user must not be banned' }); return; }
    res.json(data.messages.filter(message => message.roomId === req.params.roomId));
});
// Validate and save an HTTP message, then broadcast it to the room's WebSocket clients.
app.post('/api/rooms/:roomId/messages', (req, res) => {
    const room = findRoom(req.params.roomId);
    const user = findUser(req.body?.userId);
    if (!room || !user) { res.status(404).json({ error: 'room or user not found' }); return; }
    if (findBan(user, room)) { res.status(403).json({ error: 'user is banned from this room' }); return; }
    if (!room.hasParticipant(user.id) && !user.isAdmin()) { res.status(403).json({ error: 'join the room first' }); return; }
    if (!validText(req.body?.text)) { res.status(400).json({ error: 'text is required' }); return; }
    res.status(201).json(createMessage(user, room, req.body.text));
});
// Return all active bans to an admin.
app.get('/api/bans', (req, res) => {
    if (!findUser(req.query['adminId'])?.isAdmin()) { res.status(403).json({ error: 'admin required' }); return; }
    res.json(data.bans);
});
// Let an admin ban a non-admin user globally or from one room, remove them from saved participants, and disconnect affected sockets.
app.post('/api/bans', (req, res) => {
    const { adminId, username, roomId = 'GLOBAL', reason } = req.body ?? {};
    if (!findUser(adminId)?.isAdmin()) { res.status(403).json({ error: 'admin required' }); return; }
    const targetUser = validText(username) ? data.users.find(user => user.username.toLowerCase() === username.trim().toLowerCase()) : undefined;
    if (!targetUser) { res.status(400).json({ error: 'existing username is required' }); return; }
    if (targetUser.isAdmin()) { res.status(403).json({ error: 'cannot ban an admin' }); return; }
    if (roomId !== 'GLOBAL' && !findRoom(roomId)) { res.status(404).json({ error: 'room not found' }); return; }
    const ban = new Ban(randomUUID(), targetUser.username, roomId, new Date(), validText(reason) ? reason.trim() : undefined);
    data.bans.push(ban);
    for (const room of data.rooms) {
        if (ban.isBanned(targetUser.username, room.id)) room.removeParticipant(targetUser.id);
    }
    save();
    for (const [socket, connection] of connections) {
        if (ban.isBanned(connection.user.username, connection.room.id)) {
            socket.send(JSON.stringify({ type: 'banned', ban: ban.toClientStorage() }));
            leave(socket);
            socket.close(1008, 'Banned from room');
        }
    }
    res.status(201).json(ban);
});
// Let an admin remove an active ban by ID.
app.delete('/api/bans/:banId', (req, res) => {
    const adminId = req.query['adminId'] ?? req.body?.adminId;
    if (!findUser(adminId)?.isAdmin()) { res.status(403).json({ error: 'admin required' }); return; }
    const index = data.bans.findIndex(ban => ban.id === req.params.banId);
    if (index === -1) { res.status(404).json({ error: 'ban not found' }); return; }
    const [removed] = data.bans.splice(index, 1);
    save();
    res.json(removed);
});
// Return a JSON 404 response for routes that do not match an API endpoint.
app.use((_req, res) => res.status(404).json({ error: 'route not found' }));

// Register handlers for each new WebSocket connection.
wss.on('connection', socket => {
    // Process JSON events sent by this socket and report invalid requests to the client.
    socket.on('message', raw => {
        try {
            const event = JSON.parse(raw.toString());
            if (!event || typeof event !== 'object') throw new Error('Expected a JSON object');
            if (event.type === 'join') {
                // Check membership or admin status before subscribing to live room events.
                const user = findUser(event.userId);
                const room = findRoom(event.roomId);
                if (!user || !room) throw new Error('room or user not found');
                if (findBan(user, room)) throw new Error('user is banned from this room');
                if (!room.hasParticipant(user.id) && !user.isAdmin()) throw new Error('join the room through the HTTP API first');
                leave(socket);
                connections.set(socket, { user, room });
                user.setOnline(true);
                socket.send(JSON.stringify({ type: 'joined', roomId: room.id, userId: user.id }));
                presence(room);
            } else if (event.type === 'message') {
                // Only a joined, non-banned user can send a message to their current room.
                const connection = connections.get(socket);
                if (!connection) throw new Error('join a room first');
                if (findBan(connection.user, connection.room)) throw new Error('user is banned from this room');
                if (!validText(event.text)) throw new Error('text is required');
                createMessage(connection.user, connection.room, event.text);
            } else throw new Error('unknown event type');
        } catch (error) {
            socket.send(JSON.stringify({ type: 'error', error: error instanceof Error ? error.message : 'invalid event' }));
        }
    });
    // Clean up presence when the socket closes and log any socket errors.
    socket.on('close', () => leave(socket));
    socket.on('error', error => console.error('WebSocket error:', error.message));
});
const port = Number(process.env['PORT'] || 3333);
// Start the HTTP and WebSocket server on the same port.
server.listen(port, () => console.log(`Chat server listening on http://localhost:${port}`));
