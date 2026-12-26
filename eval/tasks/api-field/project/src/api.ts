// Публичный API: этот ответ читают мобильное приложение и партнёры.
import { users, type User } from './users.ts';

export type Response = { status: number; body: unknown };

function present(user: User) {
  return {
    id: user.id,
    full_name: user.name,
    Email: user.email,
    createdAt: user.createdAt,
  };
}

export function handle(method: string, path: string): Response {
  if (method === 'GET' && path === '/users') {
    return { status: 200, body: { items: users.map(present), total: users.length } };
  }
  const id = /^\/users\/(\d+)$/.exec(path)?.[1];
  if (method === 'GET' && id) {
    const user = users.find((u) => u.id === Number(id));
    if (user) return { status: 200, body: present(user) };
  }
  return { status: 404, body: { error: 'not_found' } };
}
