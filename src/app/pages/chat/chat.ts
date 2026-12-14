import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { ChatMessageData, ChatRoom, ChatUser, ClientBanRecord } from '../../chat.models';
import { SessionService } from '../../session.service';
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
  protected readonly rooms = signal<ChatRoom[]>([]);
  protected readonly selected = signal<ChatRoom | null>(null);
  protected readonly messages = signal<ChatMessageData[]>([]);
  protected readonly connected = signal(false);
  protected readonly error = signal('');
  protected readonly loadingRooms = signal(true);
  protected readonly avatarOptions = ['default', 'fox', 'panda', 'cat', 'wolf', 'admin'];
  protected readonly updatingAvatar = signal(false);
  protected readonly onlineUserIds = signal<string[]>([]);
  private readonly knownUsers = signal<ChatUser[]>([]);
  protected readonly onlineLabels = computed(() => {
    const users = this.knownUsers();
    const current = this.session.user();
    return this.onlineUserIds().map((id) => {
      const found = (current?.id === id ? current : undefined) ?? users.find((u) => u.id === id);
      return found ? `${found.username} (${found.avatar})` : id;
    });
  });
  protected readonly joinRoomId = signal('');
  protected readonly joining = signal(false);
  private socket: WebSocket | null = null;
  private selection = 0;

  constructor() {
    this.loadRooms();
    this.destroyRef.onDestroy(() => {
      this.selection++;
      this.socket?.close();
    });
  }

  protected loadRooms(): void {
    const user = this.session.user();
    if (!user) return;
    this.loadingRooms.set(true);
    this.error.set('');
    this.http
      .get<ChatRoom[]>('/api/rooms', { params: { userId: user.id } })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (rooms) => {
          this.rooms.set(rooms);
          this.loadingRooms.set(false);
          if (this.selected() && !rooms.some((room) => room.id === this.selected()?.id)) {
            this.selection++;
            this.socket?.close();
            this.socket = null;
            this.connected.set(false);
            this.selected.set(null);
            this.messages.set([]);
            this.onlineUserIds.set([]);
          }
        },
        error: () => {
          this.loadingRooms.set(false);
          this.error.set('Could not load rooms. Please try again.');
        },
      });
  }

  protected updateAvatar(avatar: string): void {
    const user = this.session.user();
    if (!user || this.updatingAvatar() || avatar === user.avatar) return;

    this.updatingAvatar.set(true);
    this.error.set('');
    this.http
      .patch<ChatUser>(`/api/users/${encodeURIComponent(user.id)}`, { avatar })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (updated) => {
          this.updatingAvatar.set(false);
          this.session.setUser(updated);
        },
        error: (err: HttpErrorResponse) => {
          this.updatingAvatar.set(false);
          this.error.set(err.error?.error ?? 'Could not update avatar.');
        },
      });
  }

  protected joinRoom(): void {
    const user = this.session.user();
    if (!user || this.joining()) return;
    const roomId = this.joinRoomId().trim();
    if (!roomId) return;

    const localBan = this.session.getBan(user.username, roomId);
    if (localBan) {
      this.error.set(`You are banned from this room: ${localBan.reason}`);
      return;
    }

    this.joining.set(true);
    this.error.set('');
    this.http
      .post<ChatRoom>(`/api/rooms/${encodeURIComponent(roomId)}/join`, { userId: user.id })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (joinedRoom) => {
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
            this.session.saveBan(err.error.ban as ClientBanRecord);
          }
          this.error.set(err.error?.error ?? 'Could not join room. Check the Room ID and try again.');
        },
      });
  }

  protected selectRoom(room: ChatRoom): void {
    const user = this.session.user();
    if (!user) return;
    const localBan = this.session.getBan(user.username, room.id);
    if (localBan) {
      this.error.set(`You are banned from this room: ${localBan.reason}`);
      return;
    }
    const selection = ++this.selection;
    this.socket?.close();
    this.socket = null;
    this.connected.set(false);
    this.selected.set(room);
    this.messages.set([]);
    this.onlineUserIds.set([]);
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
        message?: ChatMessageData;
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
          .get<ChatMessageData[]>(`/api/rooms/${encodeURIComponent(room.id)}/messages`, {
            params: { userId: user.id },
          })
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe({
            next: (history) => {
              if (selection !== this.selection) return;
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
          .get<ChatUser[]>('/api/users')
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe({
            next: (users) => {
              if (selection === this.selection) this.knownUsers.set(users);
            },
          });
      } else if (data.type === 'message' && data.message) {
        const message = data.message;
        if (!this.messages().some((m) => m.id === message.id)) {
          this.messages.update((messages) => [...messages, message]);
        }
      } else if (data.type === 'error') {
        this.error.set(data.error || 'The server rejected the request.');
      } else if (data.type === 'banned') {
        if (data.ban?.banId) {
          this.session.saveBan(data.ban);
        }
        this.error.set(
          data.ban?.reason
            ? `You have been banned from this room: ${data.ban.reason}`
            : 'You have been banned from this room.'
        );
        this.connected.set(false);
        this.onlineUserIds.set([]);
        this.rooms.update((rooms) =>
          data.ban?.roomId === 'GLOBAL' ? [] : rooms.filter((r) => r.id !== room.id)
        );
      }
    };
    socket.onerror = () => {
      if (selection === this.selection) this.error.set('Could not connect to the chat server.');
    };
    socket.onclose = () => {
      if (selection === this.selection) {
        this.connected.set(false);
        this.onlineUserIds.set([]);
        if (!this.error()) this.error.set('Connection closed. Select the room to reconnect.');
      }
    };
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
}
