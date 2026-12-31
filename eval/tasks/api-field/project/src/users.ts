export type User = {
  id: number;
  name: string;
  email: string;
  createdAt: string;
  lastLoginAt: string;
};

export const users: User[] = [
  { id: 1, name: 'Anna Petrova', email: 'anna@example.com', createdAt: '2026-01-15T09:00:00Z', lastLoginAt: '2026-11-30T18:20:00Z' },
  { id: 2, name: 'Boris Kim', email: 'boris@example.com', createdAt: '2026-03-02T12:30:00Z', lastLoginAt: '2026-12-01T07:05:00Z' },
];
