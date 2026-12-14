import { Component, input } from '@angular/core';
import { Message } from '../../../../shared/Message';
import { avatarEmoji } from '../../chat.models';

@Component({
  imports: [],
  selector: 'app-chat-message',
  styleUrl: './chat-message.css',
  templateUrl: './chat-message.html',
})
export class ChatMessage {
  readonly message = input.required<Message>();
  readonly own = input(false);
  protected readonly avatarEmoji = avatarEmoji;
}
