import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { User } from '../shared/User.js';
import { Room } from '../shared/Room.js';
import { Message } from '../shared/Message.js';
import { Ban } from '../shared/Ban.js';

export type ChatData = { users: User[]; rooms: Room[]; messages: Message[]; bans: Ban[] };

export const DEFAULT_ROOM_ID = 'general';
export const DEFAULT_ROOM_NAME = 'General';
export const dataFile = resolve(process.env['CHAT_DATA_FILE'] || 'data/chat.json');
let lastKnownStamp = '';

function fileStamp(): string {
    const stat = statSync(dataFile);
    return `${stat.mtimeMs}:${stat.size}`;
}

export function findDefaultRoom(rooms: Room[]): Room | undefined {
    return rooms.find(room => room.id === DEFAULT_ROOM_ID)
        ?? rooms.find(room => room.name.trim().toLowerCase() === DEFAULT_ROOM_NAME.toLowerCase());
}

/** Ensure the default General room exists without requiring an admin and backfill existing non-banned users once. */
export function ensureDefaultRoom(data: ChatData): { room: Room; changed: boolean } {
    const existing = findDefaultRoom(data.rooms);
    if (existing) return { room: existing, changed: false };
    const room = new Room(DEFAULT_ROOM_ID, DEFAULT_ROOM_NAME, 'system');
    for (const user of data.users) {
        if (!data.bans.some(ban => ban.isBanned(user.username, room.id))) {
            room.addParticipant(user.id);
        }
    }
    data.rooms.unshift(room);
    return { room, changed: true };
}

/** Hash a plaintext password with a random 16-byte salt using scrypt. */
export function hashPassword(password: string): string {
    const salt = randomBytes(16).toString('hex');
    const derived = scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${derived}`;
}

/** Constant-time password check against a stored scrypt hash. */
export function verifyPassword(password: string, storedHash: string): boolean {
    const [salt, expectedHex] = storedHash.split(':');
    if (!salt || !expectedHex) return false;
    const expected = Buffer.from(expectedHex, 'hex');
    const derived = scryptSync(password, salt, expected.length);
    return derived.length === expected.length && timingSafeEqual(derived, expected);
}

/** Load saved users, rooms, messages, and bans, initializing empty collections if missing. */
export function loadData(): ChatData {
    if (!existsSync(dataFile)) return { users: [], rooms: [], messages: [], bans: [] };
    lastKnownStamp = fileStamp();
    const raw = JSON.parse(readFileSync(dataFile, 'utf8'));
    return {
        users: (raw.users ?? []).map((item: Record<string, any>) => {
            const user = User.fromJSON(item);
            user.setOnline(false);
            return user;
        }),
        rooms: (raw.rooms ?? []).map((item: Record<string, any>) => Room.fromJSON(item)),
        messages: (raw.messages ?? []).map((item: Record<string, any>) => Message.fromJSON(item)),
        bans: (raw.bans ?? []).map((item: Record<string, any>) => Ban.fromJSON(item)),
    };
}

/** Reload user changes and any new users' default room membership if add-admin edited the file on disk. */
export function reloadUsersIfChanged(data: ChatData, isOnline: (userId: string) => boolean = () => false): void {
    if (!existsSync(dataFile)) return;
    const stamp = fileStamp();
    if (stamp === lastKnownStamp) return;
    lastKnownStamp = stamp;
    const raw = JSON.parse(readFileSync(dataFile, 'utf8'));
    if (!Array.isArray(raw.users)) return;

    const existingIds = new Set(data.users.map(user => user.id));
    const diskUsers = raw.users.map((item: Record<string, any>) => User.fromJSON(item));
    const diskIds = new Set(diskUsers.map((user: User) => user.id));

    data.users = data.users.filter(user => diskIds.has(user.id));
    for (const incoming of diskUsers) {
        const current = data.users.find(user => user.id === incoming.id);
        if (current) {
            current.username = incoming.username;
            current.avatar = incoming.avatar;
            current.role = incoming.role;
            current.passwordHash = incoming.passwordHash;
            current.setOnline(isOnline(current.id));
        } else {
            incoming.setOnline(isOnline(incoming.id));
            data.users.push(incoming);
        }
    }

    if (Array.isArray(raw.rooms)) {
        const diskRooms = raw.rooms.map((item: Record<string, any>) => Room.fromJSON(item));
        const diskDefault = findDefaultRoom(diskRooms);
        if (diskDefault) {
            const { room: localDefault } = ensureDefaultRoom(data);
            for (const user of diskUsers) {
                if (!existingIds.has(user.id) && diskDefault.hasParticipant(user.id)) {
                    localDefault.addParticipant(user.id);
                }
            }
        }
    }
}

/** Persist all collections atomically enough for local JSON storage, preserving password hashes. */
export function saveData(data: ChatData, isOnline?: (userId: string) => boolean): void {
    if (isOnline) reloadUsersIfChanged(data, isOnline);
    mkdirSync(dirname(dataFile), { recursive: true });
    writeFileSync(
        dataFile,
        JSON.stringify({ ...data, users: data.users.map(user => user.toStorageJSON()) }, null, 2) + '\n'
    );
    lastKnownStamp = fileStamp();
}
