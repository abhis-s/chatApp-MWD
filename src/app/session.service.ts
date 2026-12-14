import { HttpClient } from '@angular/common/http';
import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Ban } from '../../shared/Ban';
import { User } from '../../shared/User';
import { ClientBanRecord } from './chat.models';

export function syncActiveBans(http: HttpClient, session: SessionService, destroyRef: DestroyRef): void {
  const ids = session.banIds();
  if (ids.length === 0) return;
  http
    .get<string[]>('/api/bans/active', { params: { ids: ids.join(',') } })
    .pipe(takeUntilDestroyed(destroyRef))
    .subscribe({
      next: (activeIds) => session.syncActiveBanIds(activeIds),
      error: () => {},
    });
}

@Injectable({ providedIn: 'root' })
export class SessionService {
  private readonly destroyRef = inject(DestroyRef);
  readonly user = signal<User | null>(this.readUser());

  constructor() {
    if (typeof window !== 'undefined') {
      const onStorage = (event: StorageEvent) => {
        if (event.key === 'user' || event.key === null) {
          this.user.set(this.readUser());
        }
      };
      window.addEventListener('storage', onStorage);
      this.destroyRef.onDestroy(() => window.removeEventListener('storage', onStorage));
    }
  }

  setUser(user: User): void {
    localStorage.setItem('user', JSON.stringify(user.toJSON()));
    this.user.set(user);
  }

  clear(): void {
    localStorage.removeItem('user');
    this.user.set(null);
  }

  saveBan(ban: Ban | ClientBanRecord): void {
    const record = ban instanceof Ban ? (ban.toClientStorage() as ClientBanRecord) : ban;
    const bans = this.readBans();
    if (!bans.some((item) => item.id === record.banId)) {
      const stored = [...bans.map((item) => item.toClientStorage()), record];
      localStorage.setItem('chat_bans', JSON.stringify(stored));
    }
  }

  banIds(): string[] {
    return this.readBans().map((ban) => ban.id);
  }

  syncActiveBanIds(activeIds: string[]): void {
    const active = new Set(activeIds);
    const remaining = this.readBans().filter((ban) => active.has(ban.id));
    if (remaining.length === 0) {
      localStorage.removeItem('chat_bans');
    } else {
      localStorage.setItem('chat_bans', JSON.stringify(remaining.map((ban) => ban.toClientStorage())));
    }
  }

  getGlobalBan(): Ban | null {
    return this.readBans().find((ban) => ban.roomId === 'GLOBAL') ?? null;
  }

  getBan(roomId: string): Ban | null {
    return this.readBans().find((ban) => ban.appliesToRoom(roomId)) ?? null;
  }

  private readBans(): Ban[] {
    const stored = localStorage.getItem('chat_bans');
    if (!stored) return [];
    try {
      const parsed: unknown = JSON.parse(stored);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter(
          (item): item is ClientBanRecord =>
            typeof item === 'object' &&
            item !== null &&
            'banId' in item &&
            typeof item.banId === 'string' &&
            'roomId' in item &&
            typeof item.roomId === 'string' &&
            'bannedAt' in item &&
            typeof item.bannedAt === 'string' &&
            'reason' in item &&
            typeof item.reason === 'string'
        )
        .map((item) => Ban.fromClientStorage(item));
    } catch {
      return [];
    }
  }

  private readUser(): User | null {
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
        return User.fromJSON(user as Record<string, unknown>);
      }
    } catch (error) {
      console.error('Could not read the saved user:', error);
    }
    localStorage.removeItem('user');
    return null;
  }
}
