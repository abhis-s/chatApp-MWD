import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from './app.routes';
import { SessionService } from './session.service';

const user = { id: 'user-1', username: 'Alice', avatar: 'boar', isOnline: false, role: 'user' as const };
const room = { id: 'room-1', name: 'General', createdByAdminId: 'admin-1', participantIds: [user.id] };
const history = { id: 'msg-1', roomId: room.id, senderId: user.id, senderUsername: 'Alice', senderAvatar: 'boar', text: 'Hello', timestamp: '2026-01-01T10:00:00Z' };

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

  it('posts the username and opens chat after login', async () => {
    const harness = await RouterTestingHarness.create('/login');
    const input = harness.routeNativeElement!.querySelector<HTMLInputElement>('#username')!;
    input.value = ' Alice ';
    input.dispatchEvent(new Event('input'));
    expect(harness.routeNativeElement!.querySelector('.avatar-picker')).toBeNull();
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

  it('updates the avatar from the chat sidebar and preserves it when signing in again', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([]);
    harness.detectChanges();
    const button = harness.routeNativeElement!.querySelector<HTMLButtonElement>('[aria-label="Capybara"]')!;
    button.click();
    const request = http.expectOne('/api/users/user-1');
    expect(request.request.method).toBe('PATCH');
    expect(request.request.body).toEqual({ avatar: 'capybara' });
    harness.detectChanges();
    expect(button.disabled).toBe(true);
    expect(TestBed.inject(SessionService).user()?.avatar).toBe('boar');
    request.flush({ ...user, avatar: 'capybara' });
    harness.detectChanges();
    expect(TestBed.inject(SessionService).user()?.avatar).toBe('capybara');
    expect(JSON.parse(localStorage.getItem('user')!).avatar).toBe('capybara');
    expect(harness.routeNativeElement!.querySelector<HTMLImageElement>('.profile-avatar')!.getAttribute('src'))
      .toBe('/avatars/capybara.webp');
    expect(button.getAttribute('aria-pressed')).toBe('true');

    harness.routeNativeElement!.querySelector<HTMLButtonElement>('.identity > button')!.click();
    await harness.fixture.whenStable();
    const input = harness.routeNativeElement!.querySelector<HTMLInputElement>('#username')!;
    input.value = 'Alice';
    input.dispatchEvent(new Event('input'));
    harness.routeNativeElement!.querySelector('form')!.dispatchEvent(new Event('submit'));
    const login = http.expectOne('/api/login');
    expect(login.request.body).toEqual({ username: 'Alice' });
    login.flush({ ...user, avatar: 'capybara' });
    await harness.fixture.whenStable();
    http.expectOne('/api/rooms?userId=user-1').flush([]);
    expect(TestBed.inject(SessionService).user()?.avatar).toBe('capybara');
  });

  it('keeps the previous avatar and shows an error when the update fails', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([]);
    harness.detectChanges();
    const button = harness.routeNativeElement!.querySelector<HTMLButtonElement>('[aria-label="Panda"]')!;
    button.click();
    http.expectOne('/api/users/user-1').flush({ error: 'Update rejected' }, { status: 400, statusText: 'Bad Request' });
    harness.detectChanges();
    expect(TestBed.inject(SessionService).user()?.avatar).toBe('boar');
    expect(harness.routeNativeElement?.querySelector('.avatar-error')?.textContent).toContain('Update rejected');
    expect(button.disabled).toBe(false);
  });

  it('joins a room, loads history, receives and sends messages', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([room]);
    harness.detectChanges();
    harness.routeNativeElement!.querySelector<HTMLButtonElement>('nav button')!.click();
    http.expectOne('/api/users').flush([user]);
    harness.detectChanges();
    expect(harness.routeNativeElement?.querySelector('app-room-header')?.textContent).toContain('(Alice)');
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
    http.expectOne('/api/users').flush([user]);
    FakeSocket.instances[0].receive({ type: 'error', error: 'user is banned' });
    harness.detectChanges();
    expect(harness.routeNativeElement?.textContent).toContain('user is banned');
    expect(harness.routeNativeElement!.querySelector<HTMLButtonElement>('app-chat-composer button')!.disabled).toBe(true);
  });

  it('does not show ban controls or load admin data for a non-admin', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([room]);
    harness.detectChanges();

    expect(TestBed.inject(SessionService).isAdmin()).toBe(false);
    expect(harness.routeNativeElement?.querySelector('.admin-panel')).toBeNull();
    http.expectNone('/api/users');
    http.expectNone('/api/bans?adminId=user-1');
  });

  it('ignores messages from the previous room after switching rooms', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    const secondRoom = { ...room, id: 'room-2', name: 'Other' };
    http.expectOne('/api/rooms?userId=user-1').flush([room, secondRoom]);
    harness.detectChanges();
    const buttons = harness.routeNativeElement!.querySelectorAll<HTMLButtonElement>('nav button');
    buttons[0].click();
    const firstUsers = http.expectOne('/api/users');
    const firstSocket = FakeSocket.instances[0];
    buttons[1].click();
    const secondUsers = http.expectOne('/api/users');
    secondUsers.flush([user]);
    firstUsers.flush([{ ...user, username: 'Old name' }]);
    firstSocket.receive({ type: 'message', message: history });
    expect(FakeSocket.instances.length).toBe(2);
    harness.detectChanges();
    expect(harness.routeNativeElement?.textContent).toContain('Other');
    expect(harness.routeNativeElement?.textContent).not.toContain('Hello');
    expect(harness.routeNativeElement?.querySelector('app-room-header')?.textContent).toContain('(Alice)');
  });

  it('reports participant-name lookup failures', async () => {
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([room]);
    harness.detectChanges();
    harness.routeNativeElement!.querySelector<HTMLButtonElement>('nav button')!.click();
    http.expectOne('/api/users').flush({ error: 'Unavailable' }, { status: 503, statusText: 'Unavailable' });
    harness.detectChanges();
    expect(harness.routeNativeElement?.textContent).toContain('Could not load participant names.');
    expect(harness.routeNativeElement?.querySelector('app-room-header')?.textContent).toContain('Participant names unavailable');
  });

  it('updates participant names in the header when the room list is refreshed', async () => {
    const bob = { ...user, id: 'user-2', username: 'Bob' };
    TestBed.inject(SessionService).setUser(user);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=user-1').flush([room]);
    harness.detectChanges();
    harness.routeNativeElement!.querySelector<HTMLButtonElement>('nav button')!.click();
    http.expectOne('/api/users').flush([user, bob]);
    harness.detectChanges();

    harness.routeNativeElement!.querySelector<HTMLButtonElement>('.refresh')!.click();
    http.expectOne('/api/rooms?userId=user-1').flush([{
      ...room, participantIds: [user.id, bob.id],
    }]);
    harness.detectChanges();
    expect(harness.routeNativeElement?.querySelector('app-room-header')?.textContent).toContain('(Alice, Bob)');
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

  it('lets admins ban a user globally or from a selected room', async () => {
    const admin = { ...user, id: 'admin-1', username: 'Admin', role: 'admin' as const };
    const target = { ...user, id: 'target-1', username: 'Bob' };
    const roomWithTarget = { ...room, participantIds: [user.id, target.id], participantCount: 2 };
    TestBed.inject(SessionService).setUser(admin);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=admin-1').flush([roomWithTarget]);
    http.expectOne('/api/users').flush([admin, user, target]);
    http.expectOne('/api/bans?adminId=admin-1').flush([]);
    harness.detectChanges();
    expect(harness.routeNativeElement?.querySelector('app-admin-panel')).toBeTruthy();
    harness.routeNativeElement!.querySelector<HTMLButtonElement>('nav button')!.click();
    http.expectOne('/api/users').flush([admin, user, target]);
    harness.detectChanges();
    expect(harness.routeNativeElement?.querySelector('app-room-header')?.textContent).toContain('(Alice, Bob)');
    expect(harness.routeNativeElement?.querySelector('nav button')?.textContent).toContain('(2)');

    const targetSelect = harness.routeNativeElement!.querySelector<HTMLSelectElement>('#ban-user')!;
    targetSelect.value = target.id;
    targetSelect.dispatchEvent(new Event('change'));
    const roomSelect = harness.routeNativeElement!.querySelector<HTMLSelectElement>('#ban-room')!;
    roomSelect.value = room.id;
    roomSelect.dispatchEvent(new Event('change'));
    const reason = harness.routeNativeElement!.querySelector<HTMLInputElement>('#ban-reason')!;
    reason.value = 'Spam';
    reason.dispatchEvent(new Event('input'));
    harness.detectChanges();
    harness.routeNativeElement!.querySelector<HTMLFormElement>('.admin-panel form')!.dispatchEvent(new Event('submit'));

    const request = http.expectOne('/api/bans');
    expect(request.request.body).toEqual({
      adminId: admin.id,
      username: target.username,
      roomId: room.id,
      reason: 'Spam',
    });
    request.flush({
      id: 'ban-1',
      username: target.username,
      roomId: room.id,
      bannedAt: '2026-01-01T10:00:00Z',
      reason: 'Spam',
    });
    http.expectOne('/api/users').flush([admin, user, { ...target, isOnline: false }]);
    http.expectOne('/api/rooms?userId=admin-1').flush([{ ...roomWithTarget, participantIds: [user.id], participantCount: 1 }]);
    harness.detectChanges();
    expect(harness.routeNativeElement?.textContent).toContain('Bob was banned from the room.');
    expect(harness.routeNativeElement?.textContent).toContain('Ban history');
    expect(harness.routeNativeElement?.querySelector('.ban-list')?.textContent).toContain('Spam');
    expect(harness.routeNativeElement?.querySelector('app-room-header')?.textContent).toContain('(Alice)');
    expect(harness.routeNativeElement?.querySelector('nav button')?.textContent).toContain('(1)');
  });

  it('shows ban history and reports ban submission errors in the admin panel', async () => {
    const admin = { ...user, id: 'admin-1', username: 'Admin', role: 'admin' as const };
    TestBed.inject(SessionService).setUser(admin);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=admin-1').flush([room]);
    http.expectOne('/api/users').flush([admin, user]);
    http.expectOne('/api/bans?adminId=admin-1').flush([{
      id: 'existing-ban', username: 'Alice', roomId: room.id,
      bannedAt: '2026-01-01T10:00:00Z', reason: 'Spam',
    }]);
    harness.detectChanges();
    expect(harness.routeNativeElement?.querySelector('.ban-list')?.textContent).toContain('General');
    expect(harness.routeNativeElement?.querySelector('.ban-list')?.textContent).toContain('Spam');

    const select = harness.routeNativeElement!.querySelector<HTMLSelectElement>('#ban-user')!;
    select.value = user.id;
    select.dispatchEvent(new Event('change'));
    harness.detectChanges();
    harness.routeNativeElement!.querySelector<HTMLFormElement>('app-admin-panel form')!
      .dispatchEvent(new Event('submit'));
    http.expectOne('/api/bans').flush({ error: 'Ban rejected' }, { status: 403, statusText: 'Forbidden' });
    harness.detectChanges();
    expect(harness.routeNativeElement?.querySelector('app-admin-panel [role="alert"]')?.textContent)
      .toContain('Ban rejected');
    http.expectNone('/api/users');
  });

  it('lets a room creator create rooms and add participants', async () => {
    const admin = { ...user, id: 'admin-1', username: 'Admin', role: 'admin' as const };
    const target = { ...user, id: 'target-1', username: 'Bob' };
    TestBed.inject(SessionService).setUser(admin);
    const harness = await RouterTestingHarness.create('/chat');
    http.expectOne('/api/rooms?userId=admin-1').flush([]);
    http.expectOne('/api/users').flush([admin, target]);
    http.expectOne('/api/bans?adminId=admin-1').flush([]);
    harness.detectChanges();

    const name = harness.routeNativeElement!.querySelector<HTMLInputElement>('#new-room-name')!;
    name.value = 'Team room';
    name.dispatchEvent(new Event('input'));
    harness.detectChanges();
    harness.routeNativeElement!.querySelector<HTMLFormElement>('.room-tools form')!.dispatchEvent(new Event('submit'));
    const createRequest = http.expectOne('/api/rooms');
    expect(createRequest.request.body).toEqual({ name: 'Team room', adminId: admin.id });
    const createdRoom = { id: 'team-room', name: 'Team room', createdByAdminId: admin.id, participantIds: [] };
    createRequest.flush(createdRoom);
    http.expectOne('/api/rooms?userId=admin-1').flush([createdRoom]);
    harness.detectChanges();

    const managedRoom = harness.routeNativeElement!.querySelector<HTMLSelectElement>('#managed-room')!;
    managedRoom.value = createdRoom.id;
    managedRoom.dispatchEvent(new Event('change'));
    harness.detectChanges();
    const userSelect = harness.routeNativeElement!.querySelector<HTMLSelectElement>('#new-participant')!;
    userSelect.value = target.id;
    userSelect.dispatchEvent(new Event('change'));
    harness.detectChanges();
    harness.routeNativeElement!.querySelectorAll<HTMLFormElement>('.room-tools form')[1]
      .dispatchEvent(new Event('submit'));

    const addRequest = http.expectOne(`/api/rooms/${createdRoom.id}/join`);
    expect(addRequest.request.body).toEqual({ adminId: admin.id, userId: target.id });
    const roomWithMember = { ...createdRoom, participantIds: [target.id] };
    addRequest.flush(roomWithMember);
    harness.detectChanges();
    expect(harness.routeNativeElement?.textContent).toContain('Bob added to "Team room".');
    expect(harness.routeNativeElement?.querySelector('.participant-list')).toBeNull();
  });
});
