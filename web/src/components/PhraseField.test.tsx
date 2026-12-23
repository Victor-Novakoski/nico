import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as api from "../api";
import { PhraseField } from "./PhraseField";

function Field({ initial = "" }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <PhraseField id="f" placeholder="frase" value={value} onChange={setValue} />
  );
}

const read = (spans: api.DraftSpan[]) =>
  ({ understood: true, drafts: [{ spans }] }) as unknown as api.ParseResult;
const colored = () =>
  [...document.querySelectorAll("[data-field]")].map((e) => [
    e.getAttribute("data-field"),
    e.textContent,
  ]);
const type = (value: string) =>
  fireEvent.change(screen.getByRole("textbox"), { target: { value } });

afterEach(() => vi.restoreAllMocks());

describe("PhraseField", () => {
  it("pinta o que foi lido, contando o espaço do começo", async () => {
    const preview = vi.spyOn(api, "previewDrafts").mockResolvedValue(
      read([
        { field: "amount_cents", start: 0, end: 3 },
        { field: "description", start: 7, end: 14 },
      ]),
    );
    render(<Field />);
    type(" 120");
    type(" 120 no mercado");
    await waitFor(() =>
      expect(colored()).toEqual([
        ["amount_cents", "120"],
        ["description", "mercado"],
      ]),
    );
    expect(screen.getByText("Valor")).toBeInTheDocument();
    // Só a última versão da frase é lida.
    expect(preview.mock.calls).toEqual([["120 no mercado"]]);
  });

  it("ao mudar a frase, tira a cor do que pode ter mudado", async () => {
    vi.spyOn(api, "previewDrafts").mockResolvedValueOnce(
      read([
        { field: "amount_cents", start: 0, end: 3 },
        { field: "description", start: 7, end: 14 },
      ]),
    );
    render(<Field initial="120 no mercado" />);
    await waitFor(() => expect(colored()).toHaveLength(2));
    vi.mocked(api.previewDrafts).mockReturnValue(new Promise(() => {}));
    type("120 no mercadinho");
    expect(colored()).toEqual([["amount_cents", "120"]]);
    type("1200 no mercado");
    expect(colored()).toEqual([]);
  });

  it("sem rede, o campo segue funcionando, sem cor nem erro", async () => {
    const preview = vi
      .spyOn(api, "previewDrafts")
      .mockRejectedValue(new TypeError("rede"));
    render(<Field />);
    type("120 no mercado");
    await waitFor(() => expect(preview).toHaveBeenCalled());
    expect(screen.getByRole("textbox")).toHaveValue("120 no mercado");
    expect(colored()).toEqual([]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
