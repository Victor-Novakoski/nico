import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ApiError, apiFetch, listGroups, type GroupSummary } from "../api";

export type CategoryNode = {
  id: string;
  name: string;
  parent_id: string | null;
  group_id: string | null;
  children: CategoryNode[];
};

function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : "Sem conexão com o servidor. Tente de novo.";
}

// Árvore do escopo: pessoal (group_id nulo) ou de um grupo.
function inScope(tree: CategoryNode[], groupId: string | null) {
  return tree.filter((c) => c.group_id === groupId);
}

export function Categories() {
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [tree, setTree] = useState<CategoryNode[]>([]);
  const [scope, setScope] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [newRoot, setNewRoot] = useState("");
  // Formulário aberto: nova subcategoria (id do pai) ou renomear (id).
  const [addingTo, setAddingTo] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  // Categoria com a confirmação de apagar aberta (id).
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const groupId = scope === "" ? null : scope;

  const reload = useCallback(async () => {
    setTree(await apiFetch<CategoryNode[]>("/api/categories"));
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      apiFetch<CategoryNode[]>("/api/categories"),
      listGroups().catch(() => [] as GroupSummary[]),
    ])
      .then(([categories, gs]) => {
        if (!active) return;
        setTree(categories);
        setGroups(gs);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(errorMessage(err));
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      await reload();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
      return false;
    }
    setBusy(false);
    return true;
  }

  async function handleCreate(
    e: FormEvent,
    name: string,
    parentId: string | null,
  ) {
    e.preventDefault();
    const ok = await run(async () => {
      await apiFetch("/api/categories", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          ...(parentId ? { parent_id: parentId } : {}),
          ...(groupId ? { group_id: groupId } : {}),
        }),
      });
    });
    if (!ok) return;
    if (parentId) {
      setAddingTo(null);
      setDraft("");
    } else {
      setNewRoot("");
    }
  }

  async function handleRename(e: FormEvent, id: string) {
    e.preventDefault();
    const ok = await run(async () => {
      await apiFetch(`/api/categories/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({ name: draft.trim() }),
      });
    });
    if (ok) setRenaming(null);
  }

  function handleDelete(node: CategoryNode) {
    setConfirmDeleteId(null);
    return run(async () => {
      await apiFetch(`/api/categories/${encodeURIComponent(node.id)}`, {
        method: "DELETE",
      });
    });
  }

  function handleDefaults() {
    return run(async () => {
      await apiFetch("/api/categories/defaults", {
        method: "POST",
        body: JSON.stringify(groupId ? { group_id: groupId } : {}),
      });
    });
  }

  function startAdd(id: string) {
    setRenaming(null);
    setConfirmDeleteId(null);
    setAddingTo(id);
    setDraft("");
  }

  function startRename(node: CategoryNode) {
    setAddingTo(null);
    setConfirmDeleteId(null);
    setRenaming(node.id);
    setDraft(node.name);
  }

  function row(node: CategoryNode, isRoot: boolean) {
    return (
      <div className="flex flex-col gap-2">
        {renaming === node.id ? (
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => handleRename(e, node.id)}
          >
            <label htmlFor={`rename-${node.id}`} className="font-semibold">
              Novo nome de {node.name}
            </label>
            <Input
              id={`rename-${node.id}`}
              required
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <div className="flex gap-2">
              <Button type="submit" disabled={busy}>
                Salvar
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => setRenaming(null)}
              >
                Cancelar
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <strong
              className={isRoot ? "font-display text-lg" : "font-semibold"}
            >
              {node.name}
            </strong>
            <span className="ml-auto flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={`Renomear ${node.name}`}
                onClick={() => startRename(node)}
              >
                Renomear
              </Button>
              {confirmDeleteId !== node.id && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={`Apagar ${node.name}`}
                  disabled={busy}
                  onClick={() => {
                    setError(null);
                    setConfirmDeleteId(node.id);
                  }}
                >
                  Apagar
                </Button>
              )}
            </span>
          </div>
        )}
        {renaming !== node.id && confirmDeleteId === node.id && (
          <div className="flex flex-col gap-2">
            <p className="m-0">
              Apagar {node.name}? As compras ficam sem categoria.
            </p>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="destructive"
                disabled={busy}
                onClick={() => handleDelete(node)}
              >
                Apagar
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setConfirmDeleteId(null)}
              >
                Cancelar
              </Button>
            </div>
          </div>
        )}
      </div>
    );
  }

  const visible = inScope(tree, groupId);

  return (
    <section className="mx-auto max-w-[480px] p-4 pb-24">
      <h1 className="mb-4 font-display text-3xl font-semibold">Categorias</h1>
      {groups.length > 0 && (
        <div className="mb-4 flex flex-col gap-2">
          <label htmlFor="cat-scope" className="font-semibold">
            De quem
          </label>
          <Select
            id="cat-scope"
            value={scope}
            onChange={(e) => {
              setScope(e.target.value);
              setAddingTo(null);
              setRenaming(null);
              setConfirmDeleteId(null);
              setError(null);
            }}
          >
            <option value="">Pessoal</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </Select>
        </div>
      )}
      {error && (
        <p role="alert" className="mb-3 mt-0 text-destructive">
          {error}
        </p>
      )}
      {loading ? (
        <p>Carregando…</p>
      ) : visible.length === 0 ? (
        <div className="mb-6 flex flex-col gap-3">
          <p className="m-0">Nenhuma categoria por aqui ainda.</p>
          <Button type="button" disabled={busy} onClick={handleDefaults}>
            Criar categorias iniciais
          </Button>
        </div>
      ) : (
        <ul className="mb-6 flex list-none flex-col gap-3 p-0">
          {visible.map((root) => (
            <li
              key={root.id}
              className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3 text-card-foreground"
            >
              {row(root, true)}
              {root.children.length > 0 && (
                <ul className="m-0 flex list-none flex-col gap-2 border-l border-border pl-3">
                  {root.children.map((child) => (
                    <li key={child.id}>{row(child, false)}</li>
                  ))}
                </ul>
              )}
              {addingTo === root.id ? (
                <form
                  className="flex flex-col gap-2"
                  onSubmit={(e) => handleCreate(e, draft, root.id)}
                >
                  <label htmlFor={`sub-${root.id}`} className="font-semibold">
                    Nome da subcategoria de {root.name}
                  </label>
                  <Input
                    id={`sub-${root.id}`}
                    required
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                  />
                  <div className="flex gap-2">
                    <Button type="submit" disabled={busy}>
                      Adicionar
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setAddingTo(null)}
                    >
                      Cancelar
                    </Button>
                  </div>
                </form>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  aria-label={`Nova subcategoria em ${root.name}`}
                  onClick={() => startAdd(root.id)}
                >
                  Nova subcategoria
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {!loading && (
        <>
          <h2 className="mb-2 font-display text-xl font-semibold">
            Nova categoria
          </h2>
          <form
            onSubmit={(e) => handleCreate(e, newRoot, null)}
            className="flex flex-col gap-2"
          >
            <label htmlFor="cat-new" className="font-semibold">
              Nome
            </label>
            <Input
              id="cat-new"
              required
              value={newRoot}
              onChange={(e) => setNewRoot(e.target.value)}
            />
            <Button type="submit" size="lg" disabled={busy}>
              Criar categoria
            </Button>
          </form>
        </>
      )}
    </section>
  );
}
