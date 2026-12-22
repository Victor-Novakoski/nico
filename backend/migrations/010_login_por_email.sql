-- Decisão 015: o login passa a ser por e-mail. Não há usuários reais, então só renomeia.
alter table app_user drop constraint app_user_username_key;
alter table app_user rename column username to email;
create unique index app_user_email_key on app_user (lower(email));
