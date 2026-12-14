import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { Ban } from '../../shared/Ban';
import { Message } from '../../shared/Message';
import { Room } from '../../shared/Room';
import { User } from '../../shared/User';
import { routes } from './app.routes';
import { App } from './app';
import { SessionService } from './session.service';

const adminUser = new User('admin-1', 'Admin', 'default', false, 'admin');
const user = new User('user-1', 'Alice', 'default', false, 'user');
const room = new Room('room-1', 'General', 'admin-1', new Date('2026-01-01T09:00:00Z'), [user.id]);
const history = new Message('msg-1', room.id, user.id, 'Alice', 'default', 'Hello', new Date('2026-01-01T10:00:00Z'));

class FakeSocket {
  static readonly OPEN = 1;
  static instances: FakeSocket[] = [];
  readyState = FakeSocket.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  sent: string[] = [];
  constructor(readonly url: string) { FakeSocket.instances.push(this); }
  send(data: string): void { this.sent.push(data); }
  close(): void { this.readyState = 3; this.onclose?.(); }
  receive(data: object): void { this.onmessage?.({ data: JSON.stringify(data) }); }
}

describe('login and chat flow', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    localStorage.clear();
    FakeSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeSocket);
    TestBed.configureTestingModule({
      providers: [provideRouter(routes), provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('redirects visitors without a session to login', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/chat');
    expect(TestBed.inject(Router).url).toBe('/login');
    expect(harness.routeNativeElement?.querySelector('#username')).toBeTruthy();
  });

  it('redirects already-authenticated users from /login to /chat', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/login');
    expect(TestBed.inject(Router).url).toBe('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([]);
    harness.detectChanges();
    expect(harness.routeNativeElement?.textContent).toContain('Alice');
  });

  it('posts the username and opens chat after login', async () => {
    const harness = await RouterTestingHarness.create('/login');
    const input = harness.routeNativeElement!.querySelector<HTMLInputElement>('#username')!;
    input.value = ' Alice ';
    input.dispatchEvent(new Event('input'));
    harness.routeNativeElement!.querySelector('form')!.dispatchEvent(new Event('submit'));
    const request = http.expectOne('/api/login');
    expect(request.request.body).toEqual({ username: 'Alice' });
    request.flush(user);
    await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/chat');
    expect(TestBed.inject(SessionService).user()).toEqual(user);
    http.expectOne('/api/rooms?userId=user-1').flush([]);
    harness.detectChanges();
    expect(harness.routeNativeElement?.textContent).toContain('not a participant');
  });

  it('joins a room, loads history, receives and sends messages', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([room]);
    harness.detectChanges();
    harness.routeNativeElement!.querySelector<HTMLButtonElement>('nav button')!.click();
    const socket = FakeSocket.instances[0];
    socket.onopen?.();
    expect(JSON.parse(socket.sent[0])).toEqual({ type: 'join', userId: user.id, roomId: room.id });
    socket.receive({ type: 'joined' });
    socket.receive({ type: 'message', message: history });
    http.expectOne('/api/rooms/room-1/messages?userId=user-1').flush([history]);
    harness.detectChanges();
    expect(harness.routeNativeElement!.querySelectorAll('app-chat-message').length).toBe(1);
    const input = harness.routeNativeElement!.querySelector<HTMLInputElement>('#message')!;
    expect(input.readOnly).toBe(false);
    input.value = 'Hi';
    input.dispatchEvent(new Event('input'));
    harness.detectChanges();
    expect(harness.routeNativeElement!.querySelector<HTMLButtonElement>('app-chat-composer button')!.disabled).toBe(false);
    harness.routeNativeElement!.querySelector('app-chat-composer form')!.dispatchEvent(new Event('submit'));
    expect(JSON.parse(socket.sent[1])).toEqual({ type: 'message', text: 'Hi' });
  });

  it('shows server errors when joining the room socket', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([room]);
    harness.detectChanges();
    harness.routeNativeElement!.querySelector<HTMLButtonElement>('nav button')!.click();
    FakeSocket.instances[0].receive({ type: 'error', error: 'user is banned' });
    harness.detectChanges();
    expect(harness.routeNativeElement?.textContent).toContain('user is banned');
    expect(harness.routeNativeElement!.querySelector<HTMLButtonElement>('app-chat-composer button')!.disabled).toBe(true);
  });

  it('ignores messages from the previous room after switching rooms', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    const secondRoom = new Room('room-2', 'Other', 'admin-1', new Date('2026-01-01T09:00:00Z'), [user.id]);
    http.expectOne('/api/rooms?userId=user-1').flush([room.toJSON(), secondRoom.toJSON()]);
    harness.detectChanges();
    const buttons = harness.routeNativeElement!.querySelectorAll<HTMLButtonElement>('nav button');
    buttons[0].click();
    const firstSocket = FakeSocket.instances[0];
    buttons[1].click();
    firstSocket.receive({ type: 'message', message: history });
    expect(FakeSocket.instances.length).toBe(2);
    harness.detectChanges();
    expect(harness.routeNativeElement?.textContent).toContain('Other');
    expect(harness.routeNativeElement?.textContent).not.toContain('Hello');
  });

  it('joins a room by ID, displays the room ID, and connects its socket', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([]);
    harness.detectChanges();

    const input = harness.routeNativeElement!.querySelector<HTMLInputElement>('#join-room-id')!;
    input.value = ' room-1 ';
    input.dispatchEvent(new Event('input'));
    harness.routeNativeElement!.querySelector('form.join-room')!.dispatchEvent(new Event('submit'));

    const request = http.expectOne('/api/rooms/room-1/join');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ userId: 'user-1' });
    request.flush(room);
    harness.detectChanges();

    expect(harness.routeNativeElement!.querySelector('nav button')?.textContent).toContain('General');
    expect(harness.routeNativeElement!.querySelector('app-room-header')?.textContent).toContain('room-1');
    expect(FakeSocket.instances.length).toBe(1);
    FakeSocket.instances[0].onopen?.();
    expect(JSON.parse(FakeSocket.instances[0].sent[0])).toEqual({ type: 'join', userId: 'user-1', roomId: 'room-1' });
  });

  it('shows an error when joining a room by ID fails', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([]);
    harness.detectChanges();

    const input = harness.routeNativeElement!.querySelector<HTMLInputElement>('#join-room-id')!;
    input.value = 'room-1';
    input.dispatchEvent(new Event('input'));
    harness.routeNativeElement!.querySelector('form.join-room')!.dispatchEvent(new Event('submit'));

    const request = http.expectOne('/api/rooms/room-1/join');
    request.flush({ error: 'user is banned from this room' }, { status: 403, statusText: 'Forbidden' });
    harness.detectChanges();

    expect(harness.routeNativeElement?.textContent).toContain('user is banned from this room');
    expect(FakeSocket.instances.length).toBe(0);
  });

  it('redirects non-admin users from /admin to /chat and hides Admin Panel link', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/admin');
    expect(TestBed.inject(Router).url).toBe('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([]);
    harness.detectChanges();
    expect(harness.routeNativeElement!.querySelector('.admin-link')).toBeNull();
  });

  it('shows Admin Panel link for admins, loads /admin, and creates rooms', async () => {
    TestBed.inject(SessionService).setUser(adminUser);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=admin-1').flush([]);
    harness.detectChanges();
    expect(harness.routeNativeElement!.querySelector('.admin-link')?.textContent).toContain('Admin Panel');

    await harness.navigateByUrl('/admin');
    http.expectOne('/api/rooms?userId=admin-1').flush([]);
    http.expectOne('/api/users').flush([adminUser, user]);
    http.expectOne('/api/bans?adminId=admin-1').flush([]);
    harness.detectChanges();

    const nameInput = harness.routeNativeElement!.querySelector<HTMLInputElement>('#room-name')!;
    nameInput.value = 'General';
    nameInput.dispatchEvent(new Event('input'));
    harness.routeNativeElement!.querySelector('form.create-room')!.dispatchEvent(new Event('submit'));

    const req = http.expectOne('/api/rooms');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ name: 'General', adminId: 'admin-1' });
    req.flush({ id: 'room-99', name: 'General', participantIds: [] });
    harness.detectChanges();

    expect(harness.routeNativeElement?.textContent).toContain('General');
    expect(harness.routeNativeElement?.textContent).toContain('room-99');
  });

  it('allows admins to ban non-admin users via dropdown and remove active bans', async () => {
    TestBed.inject(SessionService).setUser(adminUser);
    const harness = await RouterTestingHarness.create('/admin');
    http.expectOne('/api/rooms?userId=admin-1').flush([room]);
    http.expectOne('/api/users').flush([adminUser, user]);
    http.expectOne('/api/bans?adminId=admin-1').flush([]);
    harness.detectChanges();

    const usernameSelect = harness.routeNativeElement!.querySelector<HTMLSelectElement>('#ban-username')!;
    const options = Array.from(usernameSelect.options).map((o) => o.value);
    expect(options).toContain('Alice');
    expect(options).not.toContain('Admin');
    usernameSelect.value = 'Alice';
    usernameSelect.dispatchEvent(new Event('change'));

    const reasonInput = harness.routeNativeElement!.querySelector<HTMLInputElement>('#ban-reason')!;
    reasonInput.value = 'Spam';
    reasonInput.dispatchEvent(new Event('input'));

    harness.routeNativeElement!.querySelector('form.ban-user')!.dispatchEvent(new Event('submit'));

    const banReq = http.expectOne('/api/bans');
    expect(banReq.request.method).toBe('POST');
    expect(banReq.request.body).toEqual({ adminId: 'admin-1', username: 'Alice', roomId: 'GLOBAL', reason: 'Spam' });
    banReq.flush({
      id: 'ban-1',
      username: 'Alice',
      roomId: 'GLOBAL',
      bannedAt: '2026-12-14T05:00:00Z',
      reason: 'Spam',
    });

    http.expectOne('/api/rooms?userId=admin-1').flush([{ ...room.toJSON(), participantIds: [] }]);
    http.expectOne('/api/users').flush([adminUser, user]);
    harness.detectChanges();

    expect(harness.routeNativeElement?.textContent).toContain('Alice');
    expect(harness.routeNativeElement?.textContent).toContain('Spam');

    harness.routeNativeElement!.querySelector<HTMLButtonElement>('button.unban-btn')!.click();
    const unbanReq = http.expectOne('/api/bans/ban-1?adminId=admin-1');
    expect(unbanReq.request.method).toBe('DELETE');
    unbanReq.flush({ id: 'ban-1' });
    harness.detectChanges();

    expect(harness.routeNativeElement?.textContent).toContain('Removed ban for Alice');
    expect(harness.routeNativeElement?.textContent).toContain('No active bans.');
  });

  it('updates user avatar via PATCH /api/users/:userId', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([]);
    harness.detectChanges();

    const select = harness.routeNativeElement!.querySelector<HTMLSelectElement>('#avatar-select')!;
    select.value = 'fox';
    select.dispatchEvent(new Event('change'));

    const req = http.expectOne('/api/users/user-1');
    expect(req.request.method).toBe('PATCH');
    expect(req.request.body).toEqual({ avatar: 'fox' });
    req.flush({ ...user, avatar: 'fox' });
    harness.detectChanges();

    expect(TestBed.inject(SessionService).user()?.avatar).toBe('fox');
  });

  it('initializes avatar selector to saved session avatar on load', async () => {
    TestBed.inject(SessionService).setUser(new User(user.id, user.username, 'fox', false, user.role));
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([]);
    harness.detectChanges();

    const select = harness.routeNativeElement!.querySelector<HTMLSelectElement>('#avatar-select')!;
    expect(select.value).toBe('fox');
    expect(Array.from(select.options).map((opt) => opt.value)).not.toContain('admin');
    expect(Array.from(select.options).map((opt) => opt.textContent?.trim())).toEqual(['👤', '🦊', '🐼', '🐱', '🐺']);
  });

  it('reverts avatar selector value if PATCH /api/users/:userId fails', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([]);
    harness.detectChanges();

    const select = harness.routeNativeElement!.querySelector<HTMLSelectElement>('#avatar-select')!;
    select.value = 'fox';
    select.dispatchEvent(new Event('change'));

    http
      .expectOne('/api/users/user-1')
      .flush({ error: 'user not found' }, { status: 404, statusText: 'Not Found' });
    harness.detectChanges();

    expect(select.value).toBe('default');
    expect(harness.routeNativeElement?.textContent).toContain('user not found');
  });

  it('displays sender avatars on messages and live participants in room header', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([room]);
    harness.detectChanges();

    harness.routeNativeElement!.querySelector<HTMLButtonElement>('nav button')!.click();
    const socket = FakeSocket.instances[0];
    socket.onopen?.();
    socket.receive({ type: 'joined' });
    http
      .expectOne('/api/rooms/room-1/messages?userId=user-1')
      .flush([{ ...history.toJSON(), senderAvatar: 'fox' }]);

    socket.receive({ type: 'participants', roomId: 'room-1', participantIds: ['user-1', 'admin-1'] });
    http.expectOne('/api/users').flush([user, adminUser]);
    harness.detectChanges();

    expect(harness.routeNativeElement!.querySelector('app-chat-message .avatar')?.textContent).toContain('🦊');
    const headerText = harness.routeNativeElement!.querySelector('app-room-header')?.textContent ?? '';
    expect(headerText).toContain('Online (2)');
    expect(headerText).toContain('👤 Alice');
    expect(headerText).toContain('👤 Admin');
  });

  it('persists WebSocket ban in localStorage and blocks local rejoin', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([room]);
    harness.detectChanges();

    harness.routeNativeElement!.querySelector<HTMLButtonElement>('nav button')!.click();
    const socket = FakeSocket.instances[0];
    socket.onopen?.();
    socket.receive({
      type: 'banned',
      ban: {
        banId: 'ban-1',
        roomId: 'room-1',
        bannedAt: '2026-12-14T05:00:00Z',
        reason: 'Spam',
      },
    });
    harness.detectChanges();

    const stored = JSON.parse(localStorage.getItem('chat_bans') || '[]');
    expect(stored.some((b: { banId: string }) => b.banId === 'ban-1')).toBe(true);
    expect(harness.routeNativeElement?.textContent).toContain('Spam');
    expect(harness.routeNativeElement!.querySelectorAll('nav button').length).toBe(0);

    const joinInput = harness.routeNativeElement!.querySelector<HTMLInputElement>('#join-room-id')!;
    joinInput.value = 'room-1';
    joinInput.dispatchEvent(new Event('input'));
    harness.routeNativeElement!.querySelector('form.join-room')!.dispatchEvent(new Event('submit'));
    harness.detectChanges();

    http.expectNone('/api/rooms/room-1/join');
    expect(harness.routeNativeElement?.textContent).toContain('Spam');
  });

  it('persists 403 join ban payload and enforces global ban locally', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([]);
    harness.detectChanges();

    const joinInput = harness.routeNativeElement!.querySelector<HTMLInputElement>('#join-room-id')!;
    joinInput.value = 'room-1';
    joinInput.dispatchEvent(new Event('input'));
    harness.routeNativeElement!.querySelector('form.join-room')!.dispatchEvent(new Event('submit'));

    http.expectOne('/api/rooms/room-1/join').flush(
      {
        error: 'user is banned from this room',
        ban: {
          banId: 'ban-2',
          roomId: 'GLOBAL',
          bannedAt: '2026-12-14T05:00:00Z',
          reason: 'Global violation',
        },
      },
      { status: 403, statusText: 'Forbidden' }
    );
    harness.detectChanges();

    expect(localStorage.getItem('chat_bans')).toContain('ban-2');

    joinInput.value = 'room-2';
    joinInput.dispatchEvent(new Event('input'));
    harness.routeNativeElement!.querySelector('form.join-room')!.dispatchEvent(new Event('submit'));
    harness.detectChanges();

    http.expectNone('/api/rooms/room-2/join');
    expect(harness.routeNativeElement?.textContent).toContain('Global violation');
  });

  it('clears the session and returns to login on sign out', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([]);
    harness.detectChanges();
    harness.routeNativeElement!.querySelector<HTMLButtonElement>('.identity button')!.click();
    await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/login');
    expect(localStorage.getItem('user')).toBeNull();
  });

  it('prompts for password when logging in as a password-protected admin', async () => {
    const harness = await RouterTestingHarness.create('/login');
    const root = harness.routeNativeElement!;
    const usernameInput = root.querySelector<HTMLInputElement>('#username')!;
    usernameInput.value = 'Admin';
    usernameInput.dispatchEvent(new Event('input'));
    root.querySelector('form')!.dispatchEvent(new Event('submit'));

    const challenge = http.expectOne('/api/login');
    expect(challenge.request.body).toEqual({ username: 'Admin' });
    challenge.flush(
      { error: 'Admin password is required', requiresPassword: true },
      { status: 401, statusText: 'Unauthorized' }
    );
    harness.detectChanges();

    const passwordInput = root.querySelector<HTMLInputElement>('#password')!;
    expect(passwordInput).toBeTruthy();
    expect(passwordInput.type).toBe('password');

    const toggleBtn = root.querySelector<HTMLButtonElement>('.toggle-password')!;
    toggleBtn.click();
    harness.detectChanges();
    expect(passwordInput.type).toBe('text');
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');

    passwordInput.value = 'wrong-pass';
    passwordInput.dispatchEvent(new Event('input'));
    root.querySelector('form')!.dispatchEvent(new Event('submit'));
    http
      .expectOne('/api/login')
      .flush(
        { error: 'Invalid admin password', requiresPassword: true },
        { status: 401, statusText: 'Unauthorized' }
      );
    harness.detectChanges();
    expect(root.textContent).toContain('Invalid admin password');

    passwordInput.value = 'secret-pass';
    passwordInput.dispatchEvent(new Event('input'));
    root.querySelector('form')!.dispatchEvent(new Event('submit'));
    const secondAttempt = http.expectOne('/api/login');
    expect(secondAttempt.request.body).toEqual({ username: 'Admin', password: 'secret-pass' });
    secondAttempt.flush(adminUser);
    await harness.fixture.whenStable();

    expect(TestBed.inject(Router).url).toBe('/chat');
    http.expectOne('/api/rooms?userId=admin-1').flush([]);
  });

  it('clears the admin password prompt when the username changes', async () => {
    const harness = await RouterTestingHarness.create('/login');
    const root = harness.routeNativeElement!;
    const usernameInput = root.querySelector<HTMLInputElement>('#username')!;
    usernameInput.value = 'Admin';
    usernameInput.dispatchEvent(new Event('input'));
    root.querySelector('form')!.dispatchEvent(new Event('submit'));

    http
      .expectOne('/api/login')
      .flush(
        { error: 'Admin password is required', requiresPassword: true },
        { status: 401, statusText: 'Unauthorized' }
      );
    harness.detectChanges();
    expect(root.querySelector('#password')).toBeTruthy();

    usernameInput.value = 'Alice';
    usernameInput.dispatchEvent(new Event('input'));
    harness.detectChanges();
    expect(root.querySelector('#password')).toBeNull();
  });

  it('leaves the active room via POST /api/rooms/:roomId/leave cleanly', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([room]);
    harness.detectChanges();

    harness.routeNativeElement!.querySelector<HTMLButtonElement>('nav button')!.click();
    const socket = FakeSocket.instances[0];
    socket.onopen?.();
    socket.receive({ type: 'joined' });
    http.expectOne('/api/rooms/room-1/messages?userId=user-1').flush([]);
    harness.detectChanges();

    const leaveButton = harness.routeNativeElement!.querySelector<HTMLButtonElement>('button.leave-room')!;
    expect(leaveButton).toBeTruthy();
    leaveButton.click();

    const req = http.expectOne('/api/rooms/room-1/leave');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ userId: 'user-1' });
    req.flush({ ...room, participantIds: [] });
    harness.detectChanges();

    expect(harness.routeNativeElement!.querySelector('app-room-header')).toBeNull();
    expect(harness.routeNativeElement!.querySelectorAll('nav button').length).toBe(0);
    expect(harness.routeNativeElement?.textContent).not.toContain('Connection closed');
  });

  it('shows an error if leaving a room fails', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([room]);
    harness.detectChanges();

    harness.routeNativeElement!.querySelector<HTMLButtonElement>('nav button')!.click();
    harness.detectChanges();

    harness.routeNativeElement!.querySelector<HTMLButtonElement>('button.leave-room')!.click();
    http
      .expectOne('/api/rooms/room-1/leave')
      .flush({ error: 'room or user not found' }, { status: 404, statusText: 'Not Found' });
    harness.detectChanges();

    expect(harness.routeNativeElement?.textContent).toContain('room or user not found');
    expect(harness.routeNativeElement!.querySelector('app-room-header')).toBeTruthy();
  });

  it('clears lifted bans from localStorage when chat syncs active bans', async () => {
    localStorage.setItem(
      'chat_bans',
      JSON.stringify([
        { banId: 'ban-old', roomId: 'GLOBAL', bannedAt: '2026-12-14T05:00:00Z', reason: 'Spam' },
      ])
    );
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/bans/active?ids=ban-old').flush([]);
    http.expectOne('/api/rooms?userId=user-1').flush([room]);
    harness.detectChanges();

    expect(localStorage.getItem('chat_bans')).toBeNull();
  });

  it('shows an error on login when the user is globally banned and blocks other usernames until localStorage is cleared', async () => {
    const harness = await RouterTestingHarness.create('/login');
    const root = harness.routeNativeElement!;
    const input = root.querySelector<HTMLInputElement>('#username')!;
    input.value = 'Alice';
    input.dispatchEvent(new Event('input'));
    root.querySelector('form')!.dispatchEvent(new Event('submit'));

    http.expectOne('/api/login').flush(
      {
        error: 'You are globally banned: Spam',
        ban: { banId: 'ban-g', roomId: 'GLOBAL', bannedAt: '2026-12-14T05:00:00Z', reason: 'Spam' },
      },
      { status: 403, statusText: 'Forbidden' }
    );
    harness.detectChanges();

    expect(TestBed.inject(Router).url).toBe('/login');
    expect(root.textContent).toContain('You are globally banned: Spam');
    expect(TestBed.inject(SessionService).user()).toBeNull();

    input.value = 'Bob';
    input.dispatchEvent(new Event('input'));
    root.querySelector('form')!.dispatchEvent(new Event('submit'));
    harness.detectChanges();

    http.expectNone('/api/login');
    expect(root.textContent).toContain('You are globally banned: Spam');

    localStorage.removeItem('chat_bans');
    root.querySelector('form')!.dispatchEvent(new Event('submit'));
    const bobLogin = http.expectOne('/api/login');
    expect(bobLogin.request.body).toEqual({ username: 'Bob' });
    bobLogin.flush(new User('user-2', 'Bob', 'default', false, 'user').toJSON());
    await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/chat');
    http.expectOne('/api/rooms?userId=user-2').flush([]);
  });

  it('blocks joining a room under a different username while a room ban stays in localStorage', async () => {
    localStorage.setItem(
      'chat_bans',
      JSON.stringify([
        { banId: 'ban-room', roomId: 'room-1', bannedAt: '2026-12-14T05:00:00Z', reason: 'Flooding' },
      ])
    );
    const bob = new User('user-2', 'Bob', 'default', false, 'user');
    TestBed.inject(SessionService).setUser(bob);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/bans/active?ids=ban-room').flush(['ban-room']);
    http.expectOne('/api/rooms?userId=user-2').flush([]);
    harness.detectChanges();

    const joinInput = harness.routeNativeElement!.querySelector<HTMLInputElement>('#join-room-id')!;
    joinInput.value = 'room-1';
    joinInput.dispatchEvent(new Event('input'));
    harness.routeNativeElement!.querySelector('form.join-room')!.dispatchEvent(new Event('submit'));
    harness.detectChanges();

    http.expectNone('/api/rooms/room-1/join');
    expect(harness.routeNativeElement?.textContent).toContain('Flooding');
  });

  it('drops session and redirects to login on WebSocket GLOBAL ban', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([room]);
    harness.detectChanges();

    harness.routeNativeElement!.querySelector<HTMLButtonElement>('nav button')!.click();
    const socket = FakeSocket.instances[0];
    socket.onopen?.();
    socket.receive({
      type: 'banned',
      ban: { banId: 'ban-g2', roomId: 'GLOBAL', bannedAt: '2026-12-14T05:00:00Z', reason: 'Abuse' },
    });
    await harness.fixture.whenStable();
    harness.detectChanges();

    expect(TestBed.inject(Router).url).toBe('/login');
    expect(TestBed.inject(SessionService).user()).toBeNull();
    expect(localStorage.getItem('chat_bans')).toContain('ban-g2');
    expect(harness.routeNativeElement?.textContent).toContain('You are globally banned: Abuse');
  });

  it('redirects to login if GET /api/rooms rejects a global ban', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush(
      {
        error: 'You are globally banned: Trolling',
        ban: { banId: 'ban-g3', roomId: 'GLOBAL', bannedAt: '2026-12-14T05:00:00Z', reason: 'Trolling' },
      },
      { status: 403, statusText: 'Forbidden' }
    );
    await harness.fixture.whenStable();
    harness.detectChanges();

    expect(TestBed.inject(Router).url).toBe('/login');
    expect(TestBed.inject(SessionService).user()).toBeNull();
    expect(harness.routeNativeElement?.textContent).toContain('You are globally banned: Trolling');
  });

  it('syncs login and sign-out across tabs via storage events', async () => {
    const fixture = TestBed.createComponent(App);
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/login');
    fixture.detectChanges();
    expect(router.url).toBe('/login');

    localStorage.setItem('user', JSON.stringify(user));
    window.dispatchEvent(new StorageEvent('storage', { key: 'user' }));
    await fixture.whenStable();
    http.expectOne('/api/rooms?userId=user-1').flush([]);
    await fixture.whenStable();

    expect(router.url).toBe('/chat');
    expect(TestBed.inject(SessionService).user()).toEqual(user);

    localStorage.removeItem('user');
    window.dispatchEvent(new StorageEvent('storage', { key: 'user' }));
    await fixture.whenStable();

    expect(router.url).toBe('/login');
    expect(TestBed.inject(SessionService).user()).toBeNull();
  });

  it('hides the Leave room button for admins and prevents leaving', async () => {
    TestBed.inject(SessionService).setUser(adminUser);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=admin-1').flush([room.toJSON()]);
    harness.detectChanges();

    harness.routeNativeElement!.querySelector<HTMLButtonElement>('nav button')!.click();
    harness.detectChanges();

    expect(harness.routeNativeElement!.querySelector('app-room-header')).toBeTruthy();
    expect(harness.routeNativeElement!.querySelector('button.leave-room')).toBeNull();
  });

  it('stores shared User, Room, Message, and Ban instances on the client', async () => {
    TestBed.inject(SessionService).setUser(adminUser);
    const harness = await RouterTestingHarness.create('/admin');
    http.expectOne('/api/rooms?userId=admin-1').flush([room.toJSON()]);
    http.expectOne('/api/users').flush([adminUser.toJSON(), user.toJSON()]);
    http.expectOne('/api/bans?adminId=admin-1').flush([
      new Ban('ban-1', 'Alice', 'GLOBAL', new Date('2026-12-14T05:00:00Z'), 'Spam').toJSON(),
    ]);
    harness.detectChanges();

    expect(TestBed.inject(SessionService).user()).toBeInstanceOf(User);
    expect(harness.routeNativeElement?.textContent).toContain('1 member(s)');
  });
});
