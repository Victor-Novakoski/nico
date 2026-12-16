-- Sessão revogável: o logout incrementa a versão e derruba os tokens antigos.
alter table app_user add column session_version integer not null default 0;
