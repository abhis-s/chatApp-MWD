import { Component, DestroyRef, ElementRef, inject, signal, viewChild } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ReactiveFormsModule, FormControl, FormGroup, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { Ban } from '../../../../shared/Ban';
import { User } from '../../../../shared/User';
import { SessionService, syncActiveBans } from '../../session.service';

@Component({
  selector: 'app-login',
  imports: [ReactiveFormsModule],
  templateUrl: './login.html',
  styleUrl: './login.css',
})
export class Login {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly session = inject(SessionService);
  private readonly usernameInput = viewChild<ElementRef<HTMLInputElement>>('usernameInput');
  private readonly passwordInput = viewChild<ElementRef<HTMLInputElement>>('passwordInput');

  protected readonly isSubmitting = signal(false);
  protected readonly requiresPassword = signal(false);
  protected readonly showPassword = signal(false);
  protected readonly errorMessage = signal(
    typeof this.router.currentNavigation()?.extras.state?.['error'] === 'string'
      ? (this.router.currentNavigation()!.extras.state!['error'] as string)
      : ''
  );
  protected readonly loginForm = new FormGroup({
    username: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(40)],
    }),
    password: new FormControl('', {
      nonNullable: true,
    }),
  });

  constructor() {
    if (!this.errorMessage()) syncActiveBans(this.http, this.session, this.destroyRef);
  }

  protected onUsernameInput(): void {
    this.errorMessage.set('');
    if (this.requiresPassword()) {
      this.requiresPassword.set(false);
      this.showPassword.set(false);
      this.loginForm.controls.password.reset('');
      this.loginForm.controls.password.markAsUntouched();
    }
  }

  protected togglePasswordVisibility(): void {
    this.showPassword.update((visible) => !visible);
  }

  private focusPasswordField(): void {
    queueMicrotask(() => this.passwordInput()?.nativeElement.focus());
  }

  protected submit(): void {
    if (this.isSubmitting()) return;
    if (!this.loginForm.controls.username.value.trim()) {
      this.loginForm.controls.username.setErrors({ required: true });
    }
    if (this.loginForm.controls.username.invalid) {
      this.loginForm.markAllAsTouched();
      this.usernameInput()?.nativeElement.focus();
      return;
    }

    const localGlobalBan = this.session.getGlobalBan();
    if (localGlobalBan) {
      this.errorMessage.set(`You are globally banned: ${localGlobalBan.reason}`);
      return;
    }

    const expectingPassword = this.requiresPassword();
    const password = this.loginForm.controls.password.value;
    if (expectingPassword && !password.trim()) {
      this.loginForm.controls.password.markAsTouched();
      this.loginForm.controls.password.setErrors({ required: true });
      this.focusPasswordField();
      return;
    }

    this.isSubmitting.set(true);
    this.errorMessage.set('');

    const username = this.loginForm.controls.username.value.trim();
    const payload = expectingPassword ? { username, password } : { username };

    this.http.post<Record<string, unknown>>('/api/login', payload).subscribe({
      next: (user) => {
        this.session.setUser(User.fromJSON(user));
        this.isSubmitting.set(false);
        void this.router.navigateByUrl('/chat');
      },
      error: (error: HttpErrorResponse) => {
        this.isSubmitting.set(false);
        if (error.status === 401 && error.error?.requiresPassword) {
          this.requiresPassword.set(true);
          if (!expectingPassword) {
            this.loginForm.controls.password.reset('');
            this.loginForm.controls.password.markAsUntouched();
          } else {
            this.errorMessage.set(error.error?.error ?? 'Invalid admin password.');
          }
          this.focusPasswordField();
          return;
        }
        if (error.status === 403 && error.error?.ban?.banId) {
          this.session.saveBan(Ban.fromClientStorage(error.error.ban));
        }
        this.errorMessage.set(error.error?.error ?? 'Unable to sign in. Please try again.');
      },
    });
  }
}
