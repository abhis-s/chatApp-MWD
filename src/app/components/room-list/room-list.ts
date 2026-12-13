import { Component, input, output } from '@angular/core';
import { ChatRoom } from '../../chat.models';

@Component({
  imports: [],
  selector: 'app-room-list',
  styleUrl: './room-list.css',
  templateUrl: './room-list.html',
})
export class RoomList {
  readonly rooms = input.required<ChatRoom[]>();
  readonly selectedId = input<string | null>(null);
  readonly selectRoom = output<ChatRoom>();
}
