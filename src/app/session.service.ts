import { Injectable, signal } from '@angular/core';
import { ChatUser } from './chat.models';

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

  isAdmin(): boolean {
    return this.user()?.role === 'admin';
  }

  private readUser(): ChatUser | null {
    const stored = localStorage.getItem('user');
    if (!stored) return null;
    try {
      const user: unknown = JSON.parse(stored);
      if (typeof user === 'object' && user !== null &&
          'id' in user && typeof user.id === 'string' && user.id.length > 0 &&
          'username' in user && typeof user.username === 'string' && user.username.length > 0 &&
          'avatar' in user && typeof user.avatar === 'string' &&
          'isOnline' in user && typeof user.isOnline === 'boolean' &&
          'role' in user && (user.role === 'admin' || user.role === 'user')) {
        return { id: user.id, username: user.username, avatar: user.avatar, isOnline: user.isOnline, role: user.role };
      }
    } catch (error) {
      console.error('Could not read the saved user:', error);
    }
    localStorage.removeItem('user');
    return null;
  }
}
