export const AVATARS = [
    { id: 'boar', label: 'Boar', image: '/avatars/boar.webp' },
    { id: 'capybara', label: 'Capybara', image: '/avatars/capybara.webp' },
    { id: 'gorilla', label: 'Gorilla', image: '/avatars/gorilla.webp' },
    { id: 'lion', label: 'Lion', image: '/avatars/lion.webp' },
    { id: 'llama', label: 'Llama', image: '/avatars/llama.webp' },
    { id: 'panda', label: 'Panda', image: '/avatars/panda.webp' }
] as const;

export type AvatarId = (typeof AVATARS)[number]['id'];

export function isAvatarId(value: unknown): value is AvatarId {
    return typeof value === 'string' && AVATARS.some(avatar => avatar.id === value);
}

export function avatarImage(id: string): string {
    return AVATARS.find(avatar => avatar.id === id)?.image ?? AVATARS[0].image;
}
