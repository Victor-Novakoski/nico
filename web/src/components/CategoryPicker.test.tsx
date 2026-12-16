import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  CategoryPicker,
  categoriesForScope,
  hasCategory,
} from "./CategoryPicker";
import type { Category } from "../api";

function cat(
  id: string,
  name: string,
  children: Category[] = [],
  groupId: string | null = null,
): Category {
  return {
    id,
    name,
    parent_id: null,
    group_id: groupId,
    children: children.map((c) => ({ ...c, parent_id: id })),
  };
}

const TREE = [
  cat("c1", "Mercado", [cat("c1a", "Feira"), cat("c1b", "Padaria")]),
  cat("c2", "Lazer"),
];

describe("CategoryPicker", () => {
  it("não aparece sem categorias", () => {
    const { container } = render(
      <CategoryPicker categories={[]} value={null} onChange={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("escolhe a categoria e, se tem filhas, a subcategoria", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <CategoryPicker categories={TREE} value={null} onChange={onChange} />,
    );
    expect(screen.queryByLabelText("Subcategoria")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Categoria"), {
      target: { value: "c1" },
    });
    expect(onChange).toHaveBeenLastCalledWith("c1");
    rerender(
      <CategoryPicker categories={TREE} value="c1" onChange={onChange} />,
    );
    fireEvent.change(screen.getByLabelText("Subcategoria"), {
      target: { value: "c1b" },
    });
    expect(onChange).toHaveBeenLastCalledWith("c1b");
    rerender(
      <CategoryPicker categories={TREE} value="c1b" onChange={onChange} />,
    );
    expect(screen.getByLabelText("Categoria")).toHaveValue("c1");
    expect(screen.getByLabelText("Subcategoria")).toHaveValue("c1b");
    fireEvent.change(screen.getByLabelText("Subcategoria"), {
      target: { value: "" },
    });
    expect(onChange).toHaveBeenLastCalledWith("c1");
    fireEvent.change(screen.getByLabelText("Categoria"), {
      target: { value: "" },
    });
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("categoria sem filhas não mostra subcategoria", () => {
    render(<CategoryPicker categories={TREE} value="c2" onChange={vi.fn()} />);
    expect(screen.queryByLabelText("Subcategoria")).not.toBeInTheDocument();
  });

  it("sugerida mostra o aviso; sem sugestão, não", () => {
    const { rerender } = render(
      <CategoryPicker
        categories={TREE}
        value="c2"
        onChange={vi.fn()}
        suggested
      />,
    );
    expect(screen.getByText("Sugerida, confira.")).toBeInTheDocument();
    rerender(
      <CategoryPicker categories={TREE} value="c2" onChange={vi.fn()} />,
    );
    expect(screen.queryByText("Sugerida, confira.")).not.toBeInTheDocument();
  });

  it("filtra a árvore pelo escopo", () => {
    const tree = [...TREE, cat("g1c", "Contas da casa", [], "g1")];
    expect(categoriesForScope(tree, null).map((c) => c.id)).toEqual([
      "c1",
      "c2",
    ]);
    expect(categoriesForScope(tree, "g1").map((c) => c.id)).toEqual(["g1c"]);
    expect(hasCategory(TREE, "c1b")).toBe(true);
    expect(hasCategory(TREE, "zzz")).toBe(false);
    expect(hasCategory(TREE, null)).toBe(false);
  });
});
