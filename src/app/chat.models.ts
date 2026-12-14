export const AVATAR_EMOJIS = {
  default: '👤',
  fox: '🦊',
  panda: '🐼',
  cat: '🐱',
  wolf: '🐺',
} as const;

export type AvatarKey = keyof typeof AVATAR_EMOJIS;
export const AVATAR_OPTIONS = Object.keys(AVATAR_EMOJIS) as AvatarKey[];

export function avatarEmoji(avatar: string): string {
  return AVATAR_EMOJIS[avatar as AvatarKey] ?? AVATAR_EMOJIS.default;
}

export interface ClientBanRecord {
  banId: string;
  roomId: string;
  bannedAt: string;
  reason: string;
}
