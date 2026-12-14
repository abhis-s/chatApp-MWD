import { Component, input, output, signal } from '@angular/core';

@Component({
  imports: [],
  selector: 'app-room-header',
  styleUrl: './room-header.css',
  templateUrl: './room-header.html',
})
export class RoomHeader {
  readonly name = input.required<string>();
  readonly roomId = input.required<string>();
  readonly onlineUsers = input<string[]>([]);
  readonly canLeave = input(true);
  readonly leaving = input(false);
  readonly leaveRoom = output<void>();
  protected readonly copied = signal(false);
  private copyTimer: ReturnType<typeof setTimeout> | null = null;

  protected copyRoomId(): void {
    void navigator.clipboard?.writeText(this.roomId())?.catch(() => {});
    this.copied.set(true);
    if (this.copyTimer) clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => this.copied.set(false), 1500);
  }
}
