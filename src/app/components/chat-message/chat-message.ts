import { Component, input } from '@angular/core';
import { DatePipe } from '@angular/common';
import { ChatMessageData } from '../../chat.models';

@Component({
  imports: [DatePipe],
  selector: 'app-chat-message',
  styleUrl: './chat-message.css',
  templateUrl: './chat-message.html',
})
export class ChatMessage {
  readonly message = input.required<ChatMessageData>();
  readonly own = input(false);
}
