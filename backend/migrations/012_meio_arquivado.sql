-- Meio arquivado sai das escolhas, mas as faturas dele continuam. Nulo = em uso.
alter table payment_method add column archived_at timestamptz;
