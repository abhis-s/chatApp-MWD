import { Routes } from '@angular/router';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { Login } from './pages/login/login';
import { Chat } from './pages/chat/chat';
import { Admin } from './pages/admin/admin';
import { SessionService } from './session.service';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'login' },
  {
    path: 'login',
    component: Login,
    canActivate: [() => inject(SessionService).user() === null || inject(Router).createUrlTree(['/chat'])],
  },
  {
    path: 'chat',
    component: Chat,
    canActivate: [() => inject(SessionService).user() !== null || inject(Router).createUrlTree(['/login'])],
  },
  {
    path: 'admin',
    component: Admin,
    canActivate: [
      () => {
        const user = inject(SessionService).user();
        const router = inject(Router);
        if (!user) return router.createUrlTree(['/login']);
        return user.isAdmin() || router.createUrlTree(['/chat']);
      },
    ],
  },
  { path: '**', redirectTo: 'login' },
];
