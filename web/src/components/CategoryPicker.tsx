import { Select } from "@/components/ui/select";
import type { Category } from "../api";

type Props = {
  // Árvore já filtrada pelo escopo (veja categoriesForScope).
  categories: Category[];
  value: string | null;
  onChange: (id: string | null) => void;
  // Veio de sugestão (histórico ou IA) e a pessoa ainda não mexeu.
  suggested?: boolean;
  // Texto do aviso de sugestão; sem ele vale o genérico.
  suggestedHint?: string;
};

// Pessoal usa só categorias pessoais; grupo usa só as do próprio grupo.
export function categoriesForScope(
  tree: Category[],
  groupId: string | null,
): Category[] {
  return tree.filter((c) => (c.group_id ?? null) === groupId);
}

export function hasCategory(tree: Category[], id: string | null): boolean {
  if (!id) return false;
  return tree.some((c) => c.id === id || c.children.some((k) => k.id === id));
}

export function CategoryPicker({
  categories,
  value,
  onChange,
  suggested = false,
  suggestedHint = "Sugerida, confira.",
}: Props) {
  if (categories.length === 0) return null;

  const parent =
    categories.find(
      (c) => c.id === value || c.children.some((k) => k.id === value),
    ) ?? null;
  const child = parent?.children.find((k) => k.id === value) ?? null;

  return (
    <>
      <label className="flex flex-col gap-2 font-semibold">
        Categoria
        <Select
          value={parent?.id ?? ""}
          onChange={(e) => onChange(e.target.value || null)}
        >
          <option value="">Sem categoria</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </label>
      {parent && parent.children.length > 0 && (
        <label className="flex flex-col gap-2 font-semibold">
          Subcategoria
          <Select
            value={child?.id ?? ""}
            onChange={(e) => onChange(e.target.value || parent.id)}
          >
            <option value="">Sem subcategoria</option>
            {parent.children.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name}
              </option>
            ))}
          </Select>
        </label>
      )}
      {suggested && value && (
        <small className="-mt-2 text-aviso">{suggestedHint}</small>
      )}
    </>
  );
}
