import { Component, effect, inject, untracked } from '@angular/core';
import { Router, RouterOutlet } from '@angular/router';
import { SessionService } from './session.service';

@Component({
  imports: [RouterOutlet],
  selector: 'app-root',
  styleUrl: './app.css',
  templateUrl: './app.html',
})
export class App {
  private readonly session = inject(SessionService);
  private readonly router = inject(Router, { optional: true });

  constructor() {
    let previous = untracked(() => this.session.user());
    effect(() => {
      const current = this.session.user();
      const changed = (previous?.id ?? null) !== (current?.id ?? null) || previous?.isAdmin() !== current?.isAdmin();
      previous = current;
      if (!changed || !this.router) return;

      const path = this.router.url.split(/[?#]/)[0];
      if (!current && path !== '/login') {
        void this.router.navigateByUrl('/login');
      } else if (current && path === '/login') {
        void this.router.navigateByUrl('/chat');
      } else if (current && !current.isAdmin() && path === '/admin') {
        void this.router.navigateByUrl('/chat');
      }
    });
  }
}
