export { AVATARS, avatarImage } from '../../shared/avatars.js';

export interface ChatUser {
  id: string;
  username: string;
  avatar: string;
  isOnline: boolean;
  role: 'admin' | 'user';
}

export interface ChatBan {
  id: string;
  username: string;
  roomId: string;
  bannedAt: string;
  reason: string;
}

export interface ChatRoom {
  id: string;
  name: string;
  createdByAdminId: string;
  participantIds: string[];
  participantCount: number;
}

export interface ChatMessageData {
  id: string;
  roomId: string;
  senderId: string;
  senderUsername: string;
  senderAvatar: string;
  text: string;
  timestamp: string;
}
