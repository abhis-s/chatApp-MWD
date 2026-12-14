import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { ChatBan, ChatRoom, ChatUser } from '../../chat.models';
import { SessionService } from '../../session.service';

@Component({
  selector: 'app-admin-panel',
  imports: [ReactiveFormsModule],
  templateUrl: './admin-panel.html',
  styleUrl: './admin-panel.css',
})
export class AdminPanel {
  private readonly http = inject(HttpClient);
  private readonly destroyRef = inject(DestroyRef);
  private readonly session = inject(SessionService);

  readonly rooms = input.required<ChatRoom[]>();
  readonly users = input.required<ChatUser[]>();
  readonly usersLoading = input(false);
  readonly usersError = input('');
  readonly userBanned = output<void>();

  protected readonly bans = signal<ChatBan[]>([]);
  protected readonly bansLoading = signal(true);
  protected readonly error = signal('');
  protected readonly feedback = signal('');
  protected readonly isBanning = signal(false);
  protected readonly banForm = new FormGroup({
    targetUserId: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    roomId: new FormControl('GLOBAL', { nonNullable: true }),
    reason: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(200)] }),
  });

  constructor() {
    const user = this.session.user();
    if (!user || !this.session.isAdmin()) {
      this.bansLoading.set(false);
      return;
    }
    this.http
      .get<ChatBan[]>('/api/bans', { params: { adminId: user.id } })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (bans) => {
          this.bans.set(bans);
          this.bansLoading.set(false);
        },
        error: () => {
          this.error.set('Could not load ban history.');
          this.bansLoading.set(false);
        },
      });
  }

  protected banUser(): void {
    const admin = this.session.user();
    if (this.isBanning()) return;
    if (!admin || !this.session.isAdmin() || this.banForm.invalid) {
      this.banForm.markAllAsTouched();
      return;
    }
    const { targetUserId, roomId, reason } = this.banForm.getRawValue();
    const target = this.users().find((user) => user.id === targetUserId);
    if (!target) {
      this.error.set('Select a user to ban.');
      return;
    }
    this.isBanning.set(true);
    this.feedback.set('');
    this.error.set('');
    this.http
      .post<ChatBan>('/api/bans', {
        adminId: admin.id,
        username: target.username,
        roomId,
        reason: reason.trim() || undefined,
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (ban) => {
          this.bans.update((bans) => [ban, ...bans]);
          this.banForm.controls.reason.setValue('');
          this.feedback.set(`${target.username} was banned${roomId === 'GLOBAL' ? ' globally' : ' from the room'}.`);
          this.isBanning.set(false);
          this.userBanned.emit();
        },
        error: (error: HttpErrorResponse) => {
          this.error.set(error.error?.error ?? 'Could not ban this user.');
          this.isBanning.set(false);
        },
      });
  }

  protected roomName(roomId: string): string {
    return this.rooms().find((room) => room.id === roomId)?.name ?? 'Unknown room';
  }
}
