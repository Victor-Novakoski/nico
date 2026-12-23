import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Purchase } from "../api";
import { SavedInvoice } from "./SavedInvoice";

function purchase(installments: number, first = 1): Purchase {
  const list = Array.from({ length: installments - first + 1 }, (_, i) => ({
    number: first + i,
    amount_cents: 1000,
    invoice: {
      year: 2027,
      month: 1 + i,
      closing_date: `2027-0${1 + i}-05`,
      due_date: `2027-0${1 + i}-12`,
    },
  }));
  return {
    id: "c1",
    payment_method_id: "m1",
    group_id: null,
    description: "livro",
    total_cents: 1000,
    purchase_date: "2026-12-20",
    installments,
    status: "pendente",
    created_by_person_id: "p1",
    shares: [],
    installments_list: list,
  };
}

describe("SavedInvoice", () => {
  it("diz o vencimento e abre a fatura do cartão", () => {
    const onOpen = vi.fn();
    render(<SavedInvoice purchase={purchase(1)} onOpen={onOpen} />);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Entrou na fatura que vence em 12/01",
      }),
    );
    expect(onOpen).toHaveBeenCalledWith("m1", { year: 2027, month: 1 });
  });

  it("parcelada diz qual parcela entrou, inclusive em andamento", () => {
    const { rerender } = render(<SavedInvoice purchase={purchase(3)} />);
    expect(
      screen.getByText("A parcela 1 entrou na fatura que vence em 12/01"),
    ).toBeInTheDocument();
    rerender(<SavedInvoice purchase={purchase(5, 3)} />);
    expect(
      screen.getByText("A parcela 3 entrou na fatura que vence em 12/01"),
    ).toBeInTheDocument();
  });

  it("à vista ou sem resposta do servidor não mostra nada", () => {
    const { container, rerender } = render(<SavedInvoice purchase={null} />);
    expect(container).toBeEmptyDOMElement();
    rerender(
      <SavedInvoice purchase={{ ...purchase(1), installments_list: [] }} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
