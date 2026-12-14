import { Injectable, signal } from '@angular/core';
import { ChatUser, ClientBanRecord } from './chat.models';

@Injectable({ providedIn: 'root' })
export class SessionService {
  readonly user = signal<ChatUser | null>(this.readUser());

  setUser(user: ChatUser): void {
    localStorage.setItem('user', JSON.stringify(user));
    this.user.set(user);
  }

  clear(): void {
    localStorage.removeItem('user');
    this.user.set(null);
  }

  saveBan(ban: ClientBanRecord): void {
    const bans = this.readBans();
    if (!bans.some((item) => item.banId === ban.banId)) {
      localStorage.setItem('chat_bans', JSON.stringify([...bans, ban]));
    }
  }

  getBan(username: string, roomId: string): ClientBanRecord | null {
    const target = username.trim().toLowerCase();
    return (
      this.readBans().find(
        (ban) => ban.username.toLowerCase() === target && (ban.roomId === 'GLOBAL' || ban.roomId === roomId)
      ) ?? null
    );
  }

  private readBans(): ClientBanRecord[] {
    const stored = localStorage.getItem('chat_bans');
    if (!stored) return [];
    try {
      const parsed: unknown = JSON.parse(stored);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (item): item is ClientBanRecord =>
          typeof item === 'object' &&
          item !== null &&
          'banId' in item &&
          typeof item.banId === 'string' &&
          'username' in item &&
          typeof item.username === 'string' &&
          'roomId' in item &&
          typeof item.roomId === 'string' &&
          'bannedAt' in item &&
          typeof item.bannedAt === 'string' &&
          'reason' in item &&
          typeof item.reason === 'string'
      );
    } catch {
      return [];
    }
  }

  private readUser(): ChatUser | null {
    const stored = localStorage.getItem('user');
    if (!stored) return null;
    try {
      const user: unknown = JSON.parse(stored);
      if (
        typeof user === 'object' &&
        user !== null &&
        'id' in user &&
        typeof user.id === 'string' &&
        user.id.length > 0 &&
        'username' in user &&
        typeof user.username === 'string' &&
        user.username.length > 0 &&
        'avatar' in user &&
        typeof user.avatar === 'string' &&
        'isOnline' in user &&
        typeof user.isOnline === 'boolean' &&
        'role' in user &&
        (user.role === 'admin' || user.role === 'user')
      ) {
        return {
          id: user.id,
          username: user.username,
          avatar: user.avatar,
          isOnline: user.isOnline,
          role: user.role,
        };
      }
    } catch (error) {
      console.error('Could not read the saved user:', error);
    }
    localStorage.removeItem('user');
    return null;
  }
}
