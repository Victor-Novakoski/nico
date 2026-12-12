-- Convite ligado a um membro sem login (decisão 013): quem aceita ganha o login dessa pessoa.
-- Uma pessoa, um login: o índice único impede dois usuários para a mesma pessoa.

alter table group_invite add column person_id uuid references person (id) on delete restrict;
create unique index app_user_person_id_key on app_user (person_id);
