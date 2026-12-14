import { Component, input } from '@angular/core';

@Component({
  imports: [],
  selector: 'app-room-header',
  styleUrl: './room-header.css',
  templateUrl: './room-header.html',
})
export class RoomHeader {
  readonly name = input.required<string>();
  readonly participants = input.required<string[]>();
}
