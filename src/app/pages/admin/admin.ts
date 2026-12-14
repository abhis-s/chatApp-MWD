import { DatePipe } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { Ban } from '../../../../shared/Ban';
import { Room } from '../../../../shared/Room';
import { User } from '../../../../shared/User';
import { avatarEmoji } from '../../chat.models';
import { SessionService } from '../../session.service';

@Component({
  selector: 'app-admin',
  imports: [RouterLink, DatePipe],
  templateUrl: './admin.html',
  styleUrl: './admin.css',
})
export class Admin {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly session = inject(SessionService);
  protected readonly avatarEmoji = avatarEmoji;

  protected readonly rooms = signal<Room[]>([]);
  protected readonly users = signal<User[]>([]);
  protected readonly bannableUsers = computed(() => this.users().filter((u) => !u.isAdmin()));
  protected readonly bans = signal<Ban[]>([]);
  protected readonly roomName = signal('');
  protected readonly banUsername = signal('');
  protected readonly banRoomId = signal('GLOBAL');
  protected readonly banReason = signal('');
  protected readonly creatingRoom = signal(false);
  protected readonly banning = signal(false);
  protected readonly unbanningId = signal<string | null>(null);
  protected readonly copiedRoomId = signal<string | null>(null);
  protected readonly status = signal('');
  protected readonly error = signal('');
  private copyTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.refreshAll();
  }

  protected refreshAll(): void {
    const admin = this.session.user();
    if (!admin?.isAdmin()) return;
    this.error.set('');
    this.loadRooms(admin.id);
    this.loadUsers();
    this.loadBans(admin.id);
  }

  protected createRoom(): void {
    const admin = this.session.user();
    if (!admin?.isAdmin() || this.creatingRoom()) return;
    const name = this.roomName().trim();
    if (!name) return;

    this.creatingRoom.set(true);
    this.status.set('');
    this.error.set('');
    this.http
      .post<Record<string, unknown>>('/api/rooms', { name, adminId: admin.id })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (rawRoom) => {
          const room = Room.fromJSON(rawRoom);
          this.creatingRoom.set(false);
          this.rooms.update((rooms) => [...rooms, room]);
          this.roomName.set('');
          this.status.set(`Created room "${room.name}" (${room.id}).`);
        },
        error: (err: HttpErrorResponse) => {
          this.creatingRoom.set(false);
          this.error.set(err.error?.error ?? 'Could not create room.');
        },
      });
  }

  protected banUser(): void {
    const admin = this.session.user();
    if (!admin?.isAdmin() || this.banning()) return;
    const username = this.banUsername().trim();
    if (!username) return;
    const reason = this.banReason().trim();

    this.banning.set(true);
    this.status.set('');
    this.error.set('');
    this.http
      .post<Record<string, unknown>>('/api/bans', {
        adminId: admin.id,
        username,
        roomId: this.banRoomId(),
        ...(reason ? { reason } : {}),
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (rawBan) => {
          const ban = Ban.fromJSON(rawBan);
          this.banning.set(false);
          this.bans.update((bans) => [...bans, ban]);
          this.banUsername.set('');
          this.banReason.set('');
          this.status.set(`Banned ${ban.username} (${ban.roomId}).`);
          this.loadRooms(admin.id);
          this.loadUsers();
        },
        error: (err: HttpErrorResponse) => {
          this.banning.set(false);
          this.error.set(err.error?.error ?? 'Could not ban user.');
        },
      });
  }

  protected unbanUser(ban: Ban): void {
    const admin = this.session.user();
    if (!admin?.isAdmin() || this.unbanningId()) return;

    this.unbanningId.set(ban.id);
    this.status.set('');
    this.error.set('');
    this.http
      .delete<Record<string, unknown>>(`/api/bans/${encodeURIComponent(ban.id)}`, { params: { adminId: admin.id } })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.unbanningId.set(null);
          this.bans.update((bans) => bans.filter((item) => item.id !== ban.id));
          this.status.set(`Removed ban for ${ban.username} (${ban.roomId}).`);
        },
        error: (err: HttpErrorResponse) => {
          this.unbanningId.set(null);
          this.error.set(err.error?.error ?? 'Could not remove ban.');
        },
      });
  }

  protected copyRoomId(roomId: string): void {
    void navigator.clipboard?.writeText(roomId)?.catch(() => {});
    this.copiedRoomId.set(roomId);
    if (this.copyTimer) clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => this.copiedRoomId.set(null), 1500);
  }

  protected signOut(): void {
    this.session.clear();
    void this.router.navigateByUrl('/login');
  }

  private loadRooms(adminId: string): void {
    this.http
      .get<Record<string, unknown>[]>('/api/rooms', { params: { userId: adminId } })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (rooms) => this.rooms.set(rooms.map(Room.fromJSON)),
        error: () => this.error.set('Could not load rooms.'),
      });
  }

  private loadUsers(): void {
    this.http
      .get<Record<string, unknown>[]>('/api/users')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (rawUsers) => {
          const users = rawUsers.map(User.fromJSON);
          this.users.set(users);
          if (this.banUsername() && !users.some((u) => !u.isAdmin() && u.username === this.banUsername())) {
            this.banUsername.set('');
          }
        },
        error: () => this.error.set('Could not load users.'),
      });
  }

  private loadBans(adminId: string): void {
    this.http
      .get<Record<string, unknown>[]>('/api/bans', { params: { adminId } })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (bans) => this.bans.set(bans.map(Ban.fromJSON)),
        error: () => this.error.set('Could not load bans.'),
      });
  }
}
