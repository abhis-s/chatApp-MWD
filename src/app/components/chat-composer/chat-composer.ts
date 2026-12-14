import { Component, input, output } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';

@Component({
  imports: [ReactiveFormsModule],
  selector: 'app-chat-composer',
  styleUrl: './chat-composer.css',
  templateUrl: './chat-composer.html',
})
export class ChatComposer {
  readonly enabled = input(false);
  readonly sendMessage = output<string>();
  protected readonly text = new FormControl('', { nonNullable: true, validators: [Validators.required] });

  protected submit(): void {
    const text = this.text.value.trim();
    if (!this.enabled() || !text) return;
    this.sendMessage.emit(text);
    this.text.reset();
  }
}
