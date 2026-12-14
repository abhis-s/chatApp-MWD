import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { Ban } from '../../../../shared/Ban';
import { Message } from '../../../../shared/Message';
import { Room } from '../../../../shared/Room';
import { User } from '../../../../shared/User';
import { AVATAR_OPTIONS, ClientBanRecord, avatarEmoji } from '../../chat.models';
import { SessionService, syncActiveBans } from '../../session.service';
import { ChatComposer } from '../../components/chat-composer/chat-composer';
import { MessageList } from '../../components/message-list/message-list';
import { RoomHeader } from '../../components/room-header/room-header';
import { RoomList } from '../../components/room-list/room-list';

@Component({
  selector: 'app-chat',
  imports: [RouterLink, RoomList, RoomHeader, MessageList, ChatComposer],
  templateUrl: './chat.html',
  styleUrl: './chat.css',
})
export class Chat {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly session = inject(SessionService);
  protected readonly rooms = signal<Room[]>([]);
  protected readonly selected = signal<Room | null>(null);
  protected readonly messages = signal<Message[]>([]);
  protected readonly connected = signal(false);
  protected readonly error = signal('');
  protected readonly loadingRooms = signal(true);
  protected readonly avatarOptions = AVATAR_OPTIONS;
  protected readonly avatarEmoji = avatarEmoji;
  protected readonly updatingAvatar = signal(false);
  protected readonly onlineUserIds = signal<string[]>([]);
  private readonly knownUsers = signal<User[]>([]);
  protected readonly onlineLabels = computed(() => {
    const users = this.knownUsers();
    const current = this.session.user();
    return this.onlineUserIds().map((id) => {
      const found = (current?.id === id ? current : undefined) ?? users.find((u) => u.id === id);
      return found ? `${avatarEmoji(found.avatar)} ${found.username}` : id;
    });
  });
  protected readonly joinRoomId = signal('');
  protected readonly joining = signal(false);
  protected readonly leaving = signal(false);
  private socket: WebSocket | null = null;
  private selection = 0;

  constructor() {
    this.loadRooms();
    let syncedUserId = untracked(() => this.session.user()?.id ?? null);
    effect(() => {
      const current = this.session.user();
      if (!current || current.id === syncedUserId) return;
      syncedUserId = current.id;
      this.clearActiveRoom();
      this.loadRooms();
    });
    this.destroyRef.onDestroy(() => {
      this.clearActiveRoom();
    });
  }

  protected loadRooms(): void {
    const user = this.session.user();
    if (!user) return;
    syncActiveBans(this.http, this.session, this.destroyRef);
    this.loadingRooms.set(true);
    this.error.set('');
    this.http
      .get<Record<string, unknown>[]>('/api/rooms', { params: { userId: user.id } })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (rawRooms) => {
          const rooms = rawRooms.map(Room.fromJSON);
          this.rooms.set(rooms);
          this.loadingRooms.set(false);
          if (this.selected() && !rooms.some((room) => room.id === this.selected()?.id)) {
            this.clearActiveRoom();
          }
        },
        error: (err: HttpErrorResponse) => {
          this.loadingRooms.set(false);
          if (err.status === 403 && err.error?.ban?.roomId === 'GLOBAL') {
            this.kickGloballyBanned(
              err.error?.error ?? 'You are globally banned.',
              Ban.fromClientStorage(err.error.ban)
            );
            return;
          }
          this.error.set('Could not load rooms. Please try again.');
        },
      });
  }

  protected updateAvatar(select: HTMLSelectElement): void {
    const user = this.session.user();
    const avatar = select.value;
    if (!user || this.updatingAvatar() || avatar === user.avatar) return;

    this.updatingAvatar.set(true);
    this.error.set('');
    this.http
      .patch<Record<string, unknown>>(`/api/users/${encodeURIComponent(user.id)}`, { avatar })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (updated) => {
          this.updatingAvatar.set(false);
          this.session.setUser(User.fromJSON(updated));
        },
        error: (err: HttpErrorResponse) => {
          this.updatingAvatar.set(false);
          select.value = user.avatar;
          this.error.set(err.error?.error ?? 'Could not update avatar.');
        },
      });
  }

  protected joinRoom(): void {
    const user = this.session.user();
    if (!user || this.joining()) return;
    const roomId = this.joinRoomId().trim();
    if (!roomId) return;

    const localBan = this.session.getBan(roomId);
    if (localBan) {
      this.error.set(`You are banned from this room: ${localBan.reason}`);
      return;
    }

    this.joining.set(true);
    this.error.set('');
    this.http
      .post<Record<string, unknown>>(`/api/rooms/${encodeURIComponent(roomId)}/join`, { userId: user.id })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (rawRoom) => {
          const joinedRoom = Room.fromJSON(rawRoom);
          this.joining.set(false);
          this.joinRoomId.set('');
          this.rooms.update((rooms) =>
            rooms.some((r) => r.id === joinedRoom.id)
              ? rooms.map((r) => (r.id === joinedRoom.id ? joinedRoom : r))
              : [...rooms, joinedRoom]
          );
          this.selectRoom(joinedRoom);
        },
        error: (err: HttpErrorResponse) => {
          this.joining.set(false);
          if (err.status === 403 && err.error?.ban?.banId) {
            this.session.saveBan(Ban.fromClientStorage(err.error.ban));
          }
          this.error.set(err.error?.error ?? 'Could not join room. Check the Room ID and try again.');
        },
      });
  }

  protected selectRoom(room: Room): void {
    const user = this.session.user();
    if (!user) return;
    const localBan = this.session.getBan(room.id);
    if (localBan) {
      this.error.set(`You are banned from this room: ${localBan.reason}`);
      return;
    }
    const selection = this.clearActiveRoom();
    this.selected.set(room);
    this.error.set('');
    const url = new URL('/chat', window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    if (url.port === '4200') url.port = '3333';
    const socket = new WebSocket(url);
    this.socket = socket;
    socket.onopen = () =>
      socket.send(JSON.stringify({ type: 'join', userId: user.id, roomId: room.id }));
    socket.onmessage = (event) => {
      if (selection !== this.selection) return;
      let data: {
        type: string;
        message?: Record<string, unknown>;
        participantIds?: string[];
        ban?: ClientBanRecord;
        error?: string;
      };
      try {
        data = JSON.parse(event.data);
      } catch (error) {
        console.error('Invalid WebSocket message:', error);
        this.error.set('Received an invalid message from the server.');
        return;
      }
      if (data.type === 'joined') {
        this.connected.set(true);
        this.http
          .get<Record<string, unknown>[]>(`/api/rooms/${encodeURIComponent(room.id)}/messages`, {
            params: { userId: user.id },
          })
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe({
            next: (rawHistory) => {
              if (selection !== this.selection) return;
              const history = rawHistory.map(Message.fromJSON);
              const live = this.messages();
              const ids = new Set(history.map((message) => message.id));
              this.messages.set([...history, ...live.filter((message) => !ids.has(message.id))]);
            },
            error: () => {
              if (selection === this.selection) this.error.set('Could not load message history.');
            },
          });
      } else if (data.type === 'participants' && Array.isArray(data.participantIds)) {
        this.onlineUserIds.set(data.participantIds);
        this.http
          .get<Record<string, unknown>[]>('/api/users')
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe({
            next: (users) => {
              if (selection === this.selection) this.knownUsers.set(users.map(User.fromJSON));
            },
          });
      } else if (data.type === 'message' && data.message) {
        const message = Message.fromJSON(data.message);
        if (!this.messages().some((m) => m.id === message.id)) {
          this.messages.update((messages) => [...messages, message]);
        }
      } else if (data.type === 'error') {
        this.error.set(data.error || 'The server rejected the request.');
      } else if (data.type === 'banned') {
        const parsedBan = data.ban ? Ban.fromClientStorage(data.ban) : undefined;
        const message = parsedBan?.reason
          ? `You have been banned from this room: ${parsedBan.reason}`
          : 'You have been banned from this room.';
        if (parsedBan?.roomId === 'GLOBAL') {
          this.kickGloballyBanned(
            parsedBan.reason ? `You are globally banned: ${parsedBan.reason}` : 'You are globally banned.',
            parsedBan
          );
          return;
        }
        if (parsedBan?.id) {
          this.session.saveBan(parsedBan);
        }
        this.error.set(message);
        this.clearActiveRoom();
        this.rooms.update((rooms) => rooms.filter((r) => r.id !== room.id));
      }
    };
    socket.onerror = () => {
      if (selection === this.selection) this.error.set('Could not connect to the chat server.');
    };
    socket.onclose = () => {
      if (selection === this.selection) {
        this.connected.set(false);
        this.onlineUserIds.set([]);
        if (!this.error() && !this.leaving()) this.error.set('Connection closed. Select the room to reconnect.');
      }
    };
  }

  protected leaveRoom(): void {
    const user = this.session.user();
    const room = this.selected();
    if (!user || user.isAdmin() || !room || this.leaving()) return;

    this.leaving.set(true);
    this.error.set('');
    this.http
      .post<Record<string, unknown>>(`/api/rooms/${encodeURIComponent(room.id)}/leave`, { userId: user.id })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.leaving.set(false);
          if (this.selected()?.id === room.id) this.clearActiveRoom();
          this.rooms.update((rooms) => rooms.filter((r) => r.id !== room.id));
        },
        error: (err: HttpErrorResponse) => {
          this.leaving.set(false);
          this.error.set(err.error?.error ?? 'Could not leave room. Please try again.');
        },
      });
  }

  protected send(text: string): void {
    if (this.socket?.readyState === WebSocket.OPEN && this.connected()) {
      this.socket.send(JSON.stringify({ type: 'message', text }));
    } else {
      this.error.set('Not connected. Select a room to reconnect.');
    }
  }

  protected signOut(): void {
    this.session.clear();
    void this.router.navigateByUrl('/login');
  }

  private kickGloballyBanned(message: string, ban?: Ban): void {
    if (ban?.id) this.session.saveBan(ban);
    this.clearActiveRoom();
    this.rooms.set([]);
    this.session.clear();
    void this.router.navigate(['/login'], { state: { error: message } });
  }

  private clearActiveRoom(): number {
    const selection = ++this.selection;
    this.socket?.close();
    this.socket = null;
    this.connected.set(false);
    this.selected.set(null);
    this.messages.set([]);
    this.onlineUserIds.set([]);
    return selection;
  }
}
