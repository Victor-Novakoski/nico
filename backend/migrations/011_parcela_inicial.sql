-- Decisão 016: compra que começa da parcela N. total_cents passa a ser o que falta.
alter table purchase add column first_installment integer not null default 1;
alter table purchase add constraint purchase_first_installment_check
    check (first_installment between 1 and installments);
