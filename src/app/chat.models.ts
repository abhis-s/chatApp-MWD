export interface ChatUser {
  id: string;
  username: string;
  avatar: string;
  isOnline: boolean;
  role: 'admin' | 'user';
}

export interface ChatRoom {
  id: string;
  name: string;
  participantIds: string[];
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
