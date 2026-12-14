import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { AVATARS, avatarImage, ChatMessageData, ChatRoom, ChatUser } from '../../chat.models';
import { SessionService } from '../../session.service';
import { ChatComposer } from '../../components/chat-composer/chat-composer';
import { MessageList } from '../../components/message-list/message-list';
import { RoomHeader } from '../../components/room-header/room-header';
import { RoomList } from '../../components/room-list/room-list';
import { AdminPanel } from '../../components/admin-panel/admin-panel';

@Component({
  selector: 'app-chat',
  imports: [RoomList, RoomHeader, MessageList, ChatComposer, AdminPanel, ReactiveFormsModule],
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
  protected readonly adminUsers = signal<ChatUser[]>([]);
  protected readonly adminLoading = signal(false);
  protected readonly adminError = signal('');
  protected readonly headerUsers = signal<ChatUser[]>([]);
  protected readonly headerUsersError = signal('');
  protected readonly headerUsersLoading = signal(false);
  protected readonly avatarImage = avatarImage;
  protected readonly avatars = AVATARS;
  protected readonly updatingAvatar = signal(false);
  protected readonly avatarError = signal('');
  protected readonly createRoomForm = new FormGroup({
    name: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.maxLength(60)] }),
  });
  protected readonly addParticipantForm = new FormGroup({
    userId: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
  });
  protected readonly managedRoomId = signal('');
  protected readonly isCreatingRoom = signal(false);
  protected readonly isUpdatingParticipants = signal(false);
  protected readonly roomError = signal('');
  protected readonly roomFeedback = signal('');
  private socket: WebSocket | null = null;
  private selection = 0;

  constructor() {
    this.loadRooms();
    if (this.session.isAdmin()) this.loadAdminUsers();
    this.destroyRef.onDestroy(() => {
      this.selection++;
      this.socket?.close();
    });
  }

  protected updateAvatar(avatar: string): void {
    const user = this.session.user();
    if (!user || this.updatingAvatar() || user.avatar === avatar) return;
    this.updatingAvatar.set(true);
    this.avatarError.set('');
    this.http
      .patch<ChatUser>(`/api/users/${encodeURIComponent(user.id)}`, { avatar })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (updatedUser) => {
          if (this.session.user()?.id === user.id) this.session.setUser(updatedUser);
          this.updatingAvatar.set(false);
        },
        error: (error: HttpErrorResponse) => {
          this.avatarError.set(error.error?.error ?? 'Could not update your avatar.');
          this.updatingAvatar.set(false);
        },
      });
  }

  protected ownedRooms(): ChatRoom[] {
    const user = this.session.user();
    return user ? this.rooms().filter((room) => room.createdByAdminId === user.id) : [];
  }

  protected managedRoom(): ChatRoom | undefined {
    return this.ownedRooms().find((room) => room.id === this.managedRoomId());
  }

  protected availableParticipants(): ChatUser[] {
    const room = this.managedRoom();
    return this.adminUsers().filter((user) => !room?.participantIds.includes(user.id));
  }

  protected createRoom(): void {
    const admin = this.session.user();
    if (!this.session.isAdmin() || !admin || this.isCreatingRoom()) return;
    if (this.createRoomForm.invalid) {
      this.createRoomForm.markAllAsTouched();
      return;
    }
    this.isCreatingRoom.set(true);
    this.roomError.set('');
    this.roomFeedback.set('');
    this.http
      .post<ChatRoom>('/api/rooms', { name: this.createRoomForm.controls.name.value.trim(), adminId: admin.id })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (room) => {
          this.createRoomForm.reset();
          this.managedRoomId.set(room.id);
          this.roomFeedback.set(`Room "${room.name}" created.`);
          this.isCreatingRoom.set(false);
          this.loadRooms();
        },
        error: (error: HttpErrorResponse) => {
          this.roomError.set(error.error?.error ?? 'Could not create the room.');
          this.isCreatingRoom.set(false);
        },
      });
  }

  protected selectManagedRoom(roomId: string): void {
    this.managedRoomId.set(roomId);
    this.addParticipantForm.reset();
    this.roomError.set('');
    this.roomFeedback.set('');
  }

  protected onManagedRoomChange(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLSelectElement) this.selectManagedRoom(target.value);
  }

  protected addParticipant(): void {
    const admin = this.session.user();
    const room = this.managedRoom();
    if (!this.session.isAdmin() || !admin || !room || this.isUpdatingParticipants()) return;
    if (this.addParticipantForm.invalid) {
      this.addParticipantForm.markAllAsTouched();
      return;
    }
    const userId = this.addParticipantForm.controls.userId.value;
    const target = this.adminUsers().find((user) => user.id === userId);
    if (!target) {
      this.roomError.set('Select a user to add.');
      return;
    }
    this.isUpdatingParticipants.set(true);
    this.roomError.set('');
    this.roomFeedback.set('');
    this.http
      .post<ChatRoom>(`/api/rooms/${encodeURIComponent(room.id)}/join`, { adminId: admin.id, userId })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (updatedRoom) => {
          this.updateRoom(updatedRoom);
          this.addParticipantForm.reset();
          this.roomFeedback.set(`${target.username} added to "${room.name}".`);
          this.isUpdatingParticipants.set(false);
        },
        error: (error: HttpErrorResponse) => {
          this.roomError.set(error.error?.error ?? 'Could not add this participant.');
          this.isUpdatingParticipants.set(false);
        },
      });
  }

  protected participantNames(room: ChatRoom): string[] {
    if (this.headerUsersLoading()) return ['Loading participants...'];
    if (this.headerUsersError()) return ['Participant names unavailable'];
    return room.participantIds.map((id) =>
      this.headerUsers().find((user) => user.id === id)?.username ?? 'Unknown user',
    );
  }

  private updateRoom(updatedRoom: ChatRoom): void {
    this.rooms.update((rooms) => rooms.map((room) => room.id === updatedRoom.id ? updatedRoom : room));
    if (this.selected()?.id === updatedRoom.id) this.selected.set(updatedRoom);
  }

  protected onUserBanned(): void {
    this.loadAdminUsers();
    this.loadRooms();
  }

  protected loadAdminUsers(): void {
    if (!this.session.isAdmin()) return;
    this.adminLoading.set(true);
    this.adminError.set('');
    this.http
      .get<ChatUser[]>('/api/users')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (users) => {
          this.adminUsers.set(users);
          this.adminLoading.set(false);
        },
        error: () => {
          this.adminError.set('Could not load users.');
          this.adminLoading.set(false);
        },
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
          if (this.selected()) {
            const updated = rooms.find((room) => room.id === this.selected()?.id);
            if (updated) {
              this.selected.set(updated);
            } else {
              this.selection++;
              this.socket?.close();
              this.socket = null;
              this.connected.set(false);
              this.selected.set(null);
              this.messages.set([]);
            }
          }
        },
        error: () => {
          this.loadingRooms.set(false);
          this.error.set('Could not load rooms. Please try again.');
        },
      });
  }

  protected selectRoom(room: ChatRoom): void {
    const user = this.session.user();
    if (!user) return;
    const selection = ++this.selection;
    this.socket?.close();
    this.socket = null;
    this.connected.set(false);
    this.selected.set(room);
    this.messages.set([]);
    this.error.set('');
    this.headerUsers.set([]);
    this.headerUsersError.set('');
    this.headerUsersLoading.set(true);
    this.http
      .get<ChatUser[]>('/api/users')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (users) => {
          if (selection === this.selection) {
            this.headerUsers.set(users);
            this.headerUsersLoading.set(false);
          }
        },
        error: () => {
          if (selection === this.selection) {
            this.headerUsersError.set('Could not load participant names.');
            this.headerUsersLoading.set(false);
          }
        },
      });
    const url = new URL('/chat', window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    if (url.port === '4200') url.port = '3333';
    const socket = new WebSocket(url);
    this.socket = socket;
    socket.onopen = () =>
      socket.send(JSON.stringify({ type: 'join', userId: user.id, roomId: room.id }));
    socket.onmessage = (event) => {
      if (selection !== this.selection) return;
      let data: { type: string; message?: ChatMessageData; error?: string };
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
      } else if (data.type === 'message' && data.message) {
        const message = data.message;
        if (!this.messages().some((m) => m.id === message.id)) {
          this.messages.update((messages) => [...messages, message]);
        }
      } else if (data.type === 'error') {
        this.error.set(data.error || 'The server rejected the request.');
      } else if (data.type === 'banned') {
        this.error.set('You have been banned from this room.');
        this.connected.set(false);
      }
    };
    socket.onerror = () => {
      if (selection === this.selection) this.error.set('Could not connect to the chat server.');
    };
    socket.onclose = () => {
      if (selection === this.selection) {
        this.connected.set(false);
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
