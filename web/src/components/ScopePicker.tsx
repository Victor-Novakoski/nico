import { useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Select } from "@/components/ui/select";
import type { GroupDetail, PurchaseShare } from "../api";

export type Scope = { groupId: string | null; shares: PurchaseShare[] };

export const PERSONAL: Scope = { groupId: null, shares: [] };

const MIN_WEIGHT = 1;
const MAX_WEIGHT = 99;

type Props = {
  groups: GroupDetail[];
  value: Scope;
  onChange: (scope: Scope) => void;
};

export function equalShares(group: GroupDetail): PurchaseShare[] {
  return group.members.map((m) => ({ person_id: m.id, weight: 1 }));
}

// Mantém as partes na ordem dos membros do grupo.
function inMemberOrder(
  group: GroupDetail,
  shares: PurchaseShare[],
): PurchaseShare[] {
  return group.members.flatMap((m) => {
    const share = shares.find((s) => s.person_id === m.id);
    return share ? [share] : [];
  });
}

function storageKey(personId: string | null): string {
  return `nico:scope:${personId ?? "anon"}`;
}

export function readLastScope(
  personId: string | null,
  groups: GroupDetail[],
): Scope {
  try {
    const raw = window.localStorage.getItem(storageKey(personId));
    if (!raw) return PERSONAL;
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return PERSONAL;
    const { groupId } = data as Record<string, unknown>;
    const group = groups.find((g) => g.id === groupId);
    return group ? { groupId: group.id, shares: equalShares(group) } : PERSONAL;
  } catch {
    return PERSONAL;
  }
}

// Guarda só o grupo escolhido; as partes voltam iguais na próxima vez.
export function rememberScope(personId: string | null, scope: Scope): void {
  try {
    window.localStorage.setItem(
      storageKey(personId),
      JSON.stringify({ groupId: scope.groupId }),
    );
  } catch {
    // Armazenamento indisponível: só deixa de lembrar.
  }
}

export function ScopePicker({ groups, value, onChange }: Props) {
  const baseId = useId();
  if (groups.length === 0) return null;

  const group = groups.find((g) => g.id === value.groupId);
  const selectId = `${baseId}-grupo`;
  const checked = group ? inMemberOrder(group, value.shares) : [];
  const allSame =
    checked.length > 1 && checked.every((s) => s.weight === checked[0].weight);

  const onlyOne = group?.members.find((m) => m.id === checked[0]?.person_id);
  const splitText =
    checked.length === 1 && onlyOne
      ? `Tudo de ${onlyOne.name}`
      : allSame
        ? "Partes iguais"
        : "Partes diferentes";

  function pickGroup(id: string) {
    const chosen = groups.find((g) => g.id === id);
    if (!chosen) {
      onChange(PERSONAL);
      return;
    }
    onChange({ groupId: chosen.id, shares: equalShares(chosen) });
  }

  function toggle(target: GroupDetail, personId: string, on: boolean) {
    const others = value.shares.filter((s) => s.person_id !== personId);
    const shares = on
      ? [...others, { person_id: personId, weight: MIN_WEIGHT }]
      : others;
    onChange({ groupId: target.id, shares: inMemberOrder(target, shares) });
  }

  function setWeight(target: GroupDetail, personId: string, weight: number) {
    const shares = value.shares.map((s) =>
      s.person_id === personId ? { ...s, weight } : s,
    );
    onChange({ groupId: target.id, shares });
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2">
        <label htmlFor={selectId} className="font-semibold">
          De quem é
        </label>
        <Select
          id={selectId}
          value={group ? group.id : ""}
          onChange={(e) => pickGroup(e.target.value)}
        >
          <option value="">Só meu</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </Select>
      </div>

      {group && (
        <section className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="font-display text-base">Quem divide</h3>
            {checked.length === 0 ? (
              <p role="alert" className="text-sm text-aviso">
                Marque quem participa.
              </p>
            ) : (
              <span className="text-sm text-muted-foreground">{splitText}</span>
            )}
          </div>
          <ul className="flex flex-col">
            {group.members.map((m) => {
              const share = value.shares.find((s) => s.person_id === m.id);
              const checkId = `${baseId}-membro-${m.id}`;
              return (
                <li
                  key={m.id}
                  className="flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="flex min-h-11 items-center gap-3">
                    <Checkbox
                      id={checkId}
                      checked={share !== undefined}
                      onCheckedChange={(c) => toggle(group, m.id, c === true)}
                    />
                    <label
                      htmlFor={checkId}
                      className="flex min-h-11 items-center"
                    >
                      {m.name}
                    </label>
                  </div>
                  {share && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        aria-label={`Menos partes para ${m.name}`}
                        disabled={share.weight <= MIN_WEIGHT}
                        onClick={() => setWeight(group, m.id, share.weight - 1)}
                        className="flex h-11 w-11 items-center justify-center rounded-lg border border-border bg-surface disabled:opacity-40"
                      >
                        −
                      </button>
                      <span className="w-8 text-center tabular-nums">
                        {share.weight}
                      </span>
                      <button
                        type="button"
                        aria-label={`Mais partes para ${m.name}`}
                        disabled={share.weight >= MAX_WEIGHT}
                        onClick={() => setWeight(group, m.id, share.weight + 1)}
                        className="flex h-11 w-11 items-center justify-center rounded-lg border border-border bg-surface disabled:opacity-40"
                      >
                        +
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
