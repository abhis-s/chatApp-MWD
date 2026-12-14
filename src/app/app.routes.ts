import { Routes } from '@angular/router';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { Login } from './pages/login/login';
import { Chat } from './pages/chat/chat';
import { SessionService } from './session.service';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'login' },
  { path: 'login', component: Login },
  {
    path: 'chat',
    component: Chat,
    canActivate: [() => inject(SessionService).user() !== null || inject(Router).createUrlTree(['/login'])],
  },
  { path: '**', redirectTo: 'login' },
];
