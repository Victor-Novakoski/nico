-- Categorias (dois níveis, por pessoa ou por grupo) e sugestão por palavra.

create table category (
    id uuid primary key default gen_random_uuid(),
    person_id uuid references person (id) on delete cascade,
    group_id uuid references expense_group (id) on delete cascade,
    parent_id uuid references category (id) on delete restrict,
    name text not null check (length(btrim(name)) > 0 and length(name) <= 80),
    created_at timestamptz not null default now(),
    constraint category_one_scope check ((person_id is null) <> (group_id is null))
);
-- Nome único dentro do mesmo escopo e pai, sem diferenciar maiúsculas.
create unique index category_scope_parent_name_key
    on category (person_id, group_id, parent_id, lower(name)) nulls not distinct;
create index category_parent_id_idx on category (parent_id);

alter table purchase
    add column category_id uuid references category (id) on delete set null;
create index purchase_category_id_idx on purchase (category_id);

create table category_rule (
    word text not null check (length(btrim(word)) > 0),
    category_id uuid not null references category (id) on delete cascade,
    person_id uuid references person (id) on delete cascade,
    group_id uuid references expense_group (id) on delete cascade,
    updated_at timestamptz not null default now(),
    constraint category_rule_one_scope check ((person_id is null) <> (group_id is null)),
    constraint category_rule_scope_word_key unique nulls not distinct (person_id, group_id, word)
);
create index category_rule_category_id_idx on category_rule (category_id);
