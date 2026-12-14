import { Component, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ReactiveFormsModule, FormControl, FormGroup, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { ChatUser } from '../../chat.models';
import { SessionService } from '../../session.service';

@Component({
  selector: 'app-login',
  imports: [ReactiveFormsModule],
  templateUrl: './login.html',
  styleUrl: './login.css',
})
export class Login {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);

  protected readonly isSubmitting = signal(false);
  protected readonly errorMessage = signal('');
  protected readonly loginForm = new FormGroup({
    username: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(40)],
    }),
  });

  protected submit(): void {
    if (this.isSubmitting()) return;
    if (!this.loginForm.controls.username.value.trim()) {
      this.loginForm.controls.username.setErrors({ required: true });
    }
    if (this.loginForm.invalid) {
      this.loginForm.markAllAsTouched();
      return;
    }

    this.isSubmitting.set(true);
    this.errorMessage.set('');

    const username = this.loginForm.controls.username.value.trim();
    this.http.post<ChatUser>('/api/login', { username }).subscribe({
      next: (user) => {
        this.session.setUser(user);
        this.isSubmitting.set(false);
        void this.router.navigateByUrl('/chat');
      },
      error: (error: HttpErrorResponse) => {
        this.isSubmitting.set(false);
        this.errorMessage.set(error.error?.error ?? 'Unable to sign in. Please try again.');
      },
    });
  }

}
