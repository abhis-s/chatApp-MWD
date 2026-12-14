import { Component, input } from '@angular/core';
import { ChatMessageData } from '../../chat.models';
import { ChatMessage } from '../chat-message/chat-message';

@Component({
  imports: [ChatMessage],
  selector: 'app-message-list',
  styleUrl: './message-list.css',
  templateUrl: './message-list.html',
})
export class MessageList {
  readonly messages = input.required<ChatMessageData[]>();
  readonly userId = input.required<string>();
}
