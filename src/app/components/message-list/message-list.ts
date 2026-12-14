import { Component, ElementRef, effect, inject, input } from '@angular/core';
import { Message } from '../../../../shared/Message';
import { ChatMessage } from '../chat-message/chat-message';

@Component({
  imports: [ChatMessage],
  selector: 'app-message-list',
  styleUrl: './message-list.css',
  templateUrl: './message-list.html',
})
export class MessageList {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly messages = input.required<Message[]>();
  readonly userId = input.required<string>();

  constructor() {
    effect(() => {
      this.messages();
      queueMicrotask(() => {
        const el = this.host.nativeElement;
        el.scrollTop = el.scrollHeight;
      });
    });
  }
}
