import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { GroupDetail } from "../api";
import {
  PERSONAL,
  ScopePicker,
  equalShares,
  readLastScope,
  rememberScope,
  type Scope,
} from "./ScopePicker";

const GROUP: GroupDetail = {
  id: "g1",
  name: "Casa",
  role: "dono",
  members: [
    { id: "p1", name: "Ana", role: "dono" },
    { id: "p2", name: "Beto", role: "membro" },
    { id: "p3", name: "Caio", role: "membro" },
  ],
  my_privacy: { show_expenses: "todos", show_income: false },
};

const FULL: Scope = {
  groupId: "g1",
  shares: [
    { person_id: "p1", weight: 1 },
    { person_id: "p2", weight: 1 },
    { person_id: "p3", weight: 1 },
  ],
};

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  window.localStorage.clear();
});

describe("ScopePicker", () => {
  it("escolher grupo mostra a divisão igual", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ScopePicker groups={[GROUP]} value={PERSONAL} onChange={onChange} />,
    );
    fireEvent.change(screen.getByLabelText("De quem é"), {
      target: { value: "g1" },
    });
    expect(onChange).toHaveBeenLastCalledWith(FULL);

    rerender(<ScopePicker groups={[GROUP]} value={FULL} onChange={onChange} />);
    expect(screen.getByRole("checkbox", { name: "Ana" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Beto" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Caio" })).toBeChecked();
    expect(screen.getByText("Partes iguais")).toBeInTheDocument();
  });

  it("voltar a Só meu limpa a divisão", () => {
    const onChange = vi.fn();
    render(<ScopePicker groups={[GROUP]} value={FULL} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("De quem é"), {
      target: { value: "" },
    });
    expect(onChange).toHaveBeenLastCalledWith(PERSONAL);
  });

  it("muda as partes de um membro", () => {
    const onChange = vi.fn();
    render(<ScopePicker groups={[GROUP]} value={FULL} onChange={onChange} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Mais partes para Ana" }),
    );
    expect(onChange).toHaveBeenLastCalledWith({
      groupId: "g1",
      shares: [
        { person_id: "p1", weight: 2 },
        { person_id: "p2", weight: 1 },
        { person_id: "p3", weight: 1 },
      ],
    });
  });

  it("mostra partes diferentes e respeita o mínimo e o máximo", () => {
    const onChange = vi.fn();
    const value: Scope = {
      groupId: "g1",
      shares: [
        { person_id: "p1", weight: 99 },
        { person_id: "p2", weight: 1 },
      ],
    };
    render(<ScopePicker groups={[GROUP]} value={value} onChange={onChange} />);
    expect(screen.getByText("Partes diferentes")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Mais partes para Ana" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Menos partes para Beto" }),
    ).toBeDisabled();
    fireEvent.click(
      screen.getByRole("button", { name: "Menos partes para Ana" }),
    );
    expect(onChange).toHaveBeenLastCalledWith({
      groupId: "g1",
      shares: [
        { person_id: "p1", weight: 98 },
        { person_id: "p2", weight: 1 },
      ],
    });
  });

  it("desmarcar uma pessoa tira ela da divisão", () => {
    const onChange = vi.fn();
    render(<ScopePicker groups={[GROUP]} value={FULL} onChange={onChange} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Beto" }));
    expect(onChange).toHaveBeenLastCalledWith({
      groupId: "g1",
      shares: [
        { person_id: "p1", weight: 1 },
        { person_id: "p3", weight: 1 },
      ],
    });
  });

  it("marcar de novo volta com 1 parte, na ordem dos membros", () => {
    const onChange = vi.fn();
    const value: Scope = {
      groupId: "g1",
      shares: [{ person_id: "p1", weight: 1 }],
    };
    render(<ScopePicker groups={[GROUP]} value={value} onChange={onChange} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Caio" }));
    expect(onChange).toHaveBeenLastCalledWith({
      groupId: "g1",
      shares: [
        { person_id: "p1", weight: 1 },
        { person_id: "p3", weight: 1 },
      ],
    });
  });

  it("avisa quando ninguém está marcado", () => {
    render(
      <ScopePicker
        groups={[GROUP]}
        value={{ groupId: "g1", shares: [] }}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Marque quem participa.",
    );
  });

  it("com uma pessoa só, diz de quem é tudo", () => {
    render(
      <ScopePicker
        groups={[GROUP]}
        value={{ groupId: GROUP.id, shares: equalShares(GROUP).slice(0, 1) }}
        onChange={vi.fn()}
      />,
    );
    expect(
      screen.getByText(`Tudo de ${GROUP.members[0].name}`),
    ).toBeInTheDocument();
  });

  it("não aparece sem grupos", () => {
    const { container } = render(
      <ScopePicker groups={[]} value={PERSONAL} onChange={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("lembra só o grupo e lê de volta com partes iguais", () => {
    rememberScope("p1", FULL);
    expect(window.localStorage.getItem("nico:scope:p1")).not.toContain(
      "weight",
    );
    expect(readLastScope("p1", [GROUP])).toEqual({
      groupId: "g1",
      shares: equalShares(GROUP),
    });
  });

  it("volta para pessoal quando o grupo lembrado não existe mais", () => {
    rememberScope("p1", FULL);
    expect(readLastScope("p1", [])).toEqual(PERSONAL);
  });

  it("volta para pessoal quando nada foi guardado", () => {
    expect(readLastScope("p2", [GROUP])).toEqual(PERSONAL);
  });

  it("lembrar pessoal faz voltar a pessoal", () => {
    rememberScope("p1", FULL);
    rememberScope("p1", PERSONAL);
    expect(readLastScope("p1", [GROUP])).toEqual(PERSONAL);
  });
});
