create table orders (
  id         serial primary key,
  customer   text not null,
  email      text not null,
  item       text not null,
  price      integer not null check (price > 0),
  paid       boolean not null default false,
  created_at timestamptz not null default now()
);

create table emails (
  id       serial primary key,
  order_id integer not null references orders (id),
  subject  text not null,
  sent_at  timestamptz not null default now()
);
