import { Component, input, output } from '@angular/core';
import { Room } from '../../../../shared/Room';

@Component({
  imports: [],
  selector: 'app-room-list',
  styleUrl: './room-list.css',
  templateUrl: './room-list.html',
})
export class RoomList {
  readonly rooms = input.required<Room[]>();
  readonly selectedId = input<string | null>(null);
  readonly selectRoom = output<Room>();
}
