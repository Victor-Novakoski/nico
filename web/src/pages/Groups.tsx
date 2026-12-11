import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  ApiError,
  addGroupPerson,
  createGroup,
  createInvite,
  getGroup,
  leaveGroup,
  listGroups,
  type GroupDetail,
  type GroupSummary,
} from "../api";
import { GroupBalance } from "./GroupBalance";
import { GroupPrivacy } from "./GroupPrivacy";

type Props = { personId: string | null; initialGroupId?: string | null };

type Invite = { link: string; expiresAt: string };

function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : "Sem conexão com o servidor. Tente de novo.";
}

function formatDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}`;
}

export function Groups({ personId, initialGroupId = null }: Props) {
  const [groupId, setGroupId] = useState<string | null>(initialGroupId);

  if (groupId) {
    return (
      <GroupView
        key={groupId}
        groupId={groupId}
        personId={personId}
        onBack={() => setGroupId(null)}
      />
    );
  }
  return <GroupList onOpen={setGroupId} />;
}

function GroupList({ onOpen }: { onOpen: (id: string) => void }) {
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    listGroups()
      .then((gs) => {
        if (!active) return;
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

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setCreateError(null);
    try {
      const created = await createGroup(name.trim());
      onOpen(created.id);
      return;
    } catch (err) {
      setCreateError(errorMessage(err));
    }
    setSubmitting(false);
  }

  return (
    <main className="mx-auto max-w-[480px] p-4 pb-24">
      <h1 className="mb-4 font-display text-3xl font-semibold">Grupos</h1>
      {loading ? (
        <p>Carregando…</p>
      ) : error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : groups.length === 0 ? (
        <p className="mb-6 text-muted-foreground">
          Você ainda não está em nenhum grupo. Um grupo junta as pessoas que
          dividem gastos com você.
        </p>
      ) : (
        <ul className="mb-6 flex list-none flex-col gap-2 p-0">
          {groups.map((g) => (
            <li key={g.id}>
              <Button
                type="button"
                variant="outline"
                className="h-12 w-full justify-between"
                onClick={() => onOpen(g.id)}
              >
                <span>{g.name}</span>
                {g.role === "dono" && (
                  <span className="text-muted-foreground">dono</span>
                )}
              </Button>
            </li>
          ))}
        </ul>
      )}

      <h2 className="mb-2 font-display text-xl font-semibold">Novo grupo</h2>
      <form onSubmit={handleCreate} className="flex flex-col gap-2">
        <label htmlFor="group-name" className="font-semibold">
          Nome do grupo
        </label>
        <Input
          id="group-name"
          required
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        {createError && (
          <p role="alert" className="m-0 text-destructive">
            {createError}
          </p>
        )}
        <Button type="submit" size="lg" disabled={submitting || !name.trim()}>
          {submitting ? "Criando…" : "Criar grupo"}
        </Button>
      </form>
    </main>
  );
}

function GroupView({
  groupId,
  personId,
  onBack,
}: {
  groupId: string;
  personId: string | null;
  onBack: () => void;
}) {
  const [group, setGroup] = useState<GroupDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [personName, setPersonName] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const [invite, setInvite] = useState<Invite | null>(null);
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const linkRef = useRef<HTMLInputElement>(null);

  const [confirmLeave, setConfirmLeave] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState<string | null>(null);

  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [balanceOpen, setBalanceOpen] = useState(false);

  useEffect(() => {
    let active = true;
    getGroup(groupId)
      .then((g) => {
        if (active) setGroup(g);
      })
      .catch((err) => {
        if (active) setLoadError(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [groupId]);

  async function handleAddPerson(e: FormEvent) {
    e.preventDefault();
    const name = personName.trim();
    if (!name) return;
    setAdding(true);
    setAddError(null);
    try {
      const created = await addGroupPerson(groupId, name);
      setGroup((g) =>
        g
          ? {
              ...g,
              members: [
                ...g.members,
                {
                  id: created.id,
                  name: created.name,
                  role: "membro",
                  has_login: false,
                },
              ],
            }
          : g,
      );
      setPersonName("");
    } catch (err) {
      setAddError(errorMessage(err));
    }
    setAdding(false);
  }

  async function handleInvite() {
    setInviting(true);
    setInviteError(null);
    setNotice(null);
    try {
      const res = await createInvite(groupId);
      setInvite({
        link: `${window.location.origin}/#convite=${res.token}`,
        expiresAt: res.expires_at,
      });
    } catch (err) {
      setInviteError(errorMessage(err));
    }
    setInviting(false);
  }

  async function handleShare() {
    if (!invite) return;
    try {
      await navigator.share({
        title: group?.name,
        text: "Convite para o grupo no Nico",
        url: invite.link,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setInviteError("Não deu para compartilhar. Copie o link à mão.");
      linkRef.current?.select();
    }
  }

  async function handleCopy() {
    if (!invite) return;
    setInviteError(null);
    try {
      await navigator.clipboard.writeText(invite.link);
      setNotice("Link copiado");
    } catch {
      linkRef.current?.select();
      setInviteError("Não deu para copiar. Selecione o link e copie à mão.");
    }
  }

  async function handleLeave() {
    setLeaving(true);
    setLeaveError(null);
    try {
      await leaveGroup(groupId);
      onBack();
      return;
    } catch (err) {
      setLeaveError(errorMessage(err));
      setConfirmLeave(false);
    }
    setLeaving(false);
  }

  const canShare = typeof navigator !== "undefined" && "share" in navigator;

  if (privacyOpen && group) {
    return (
      <GroupPrivacy
        groupId={groupId}
        groupName={group.name}
        privacy={group.my_privacy}
        onChange={(privacy) =>
          setGroup((g) => (g ? { ...g, my_privacy: privacy } : g))
        }
        onBack={() => setPrivacyOpen(false)}
      />
    );
  }

  if (balanceOpen && group) {
    return (
      <GroupBalance
        groupId={groupId}
        groupName={group.name}
        members={group.members}
        personId={personId}
        onBack={() => setBalanceOpen(false)}
      />
    );
  }

  return (
    <main className="mx-auto max-w-[480px] p-4 pb-24">
      <Button
        type="button"
        variant="ghost"
        className="mb-2 -ml-3"
        onClick={onBack}
      >
        ← Voltar
      </Button>
      {loadError ? (
        <p role="alert" className="text-destructive">
          {loadError}
        </p>
      ) : !group ? (
        <p>Carregando…</p>
      ) : (
        <>
          <h1 className="mb-4 font-display text-3xl font-semibold">
            {group.name}
          </h1>
          <h2 className="mb-2 font-display text-xl font-semibold">Membros</h2>
          <ul className="mb-6 flex list-none flex-col gap-2 p-0">
            {group.members.map((m) => {
              const tags = [
                m.id === personId ? "você" : null,
                m.role === "dono" ? "dono" : null,
                m.has_login === false ? "sem login" : null,
              ].filter(Boolean);
              return (
                <li
                  key={m.id}
                  className="flex min-h-11 items-center justify-between rounded-xl border border-border bg-card p-3 text-card-foreground"
                >
                  <span>{m.name}</span>
                  {tags.length > 0 && (
                    <span className="text-muted-foreground">
                      {tags.join(" · ")}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>

          <Button
            type="button"
            variant="outline"
            className="mb-2 h-11 w-full"
            onClick={() => setBalanceOpen(true)}
          >
            Saldo e gastos
          </Button>
          <Button
            type="button"
            variant="outline"
            className="mb-6 h-11 w-full"
            onClick={() => setPrivacyOpen(true)}
          >
            O que este grupo vê de mim
          </Button>

          {group.role === "dono" && (
            <section className="mb-6 flex flex-col gap-2">
              <h2 className="font-display text-xl font-semibold">Convidar</h2>
              {!invite && (
                <Button
                  type="button"
                  disabled={inviting}
                  onClick={handleInvite}
                >
                  {inviting ? "Gerando…" : "Convidar"}
                </Button>
              )}
              {invite && (
                <>
                  <label htmlFor="invite-link" className="font-semibold">
                    Link do convite
                  </label>
                  <Input
                    id="invite-link"
                    ref={linkRef}
                    readOnly
                    value={invite.link}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <p className="m-0 text-muted-foreground">
                    Vale uma vez, até {formatDay(invite.expiresAt)}
                  </p>
                  {canShare && (
                    <Button type="button" onClick={handleShare}>
                      Compartilhar
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant={canShare ? "outline" : "default"}
                    onClick={handleCopy}
                  >
                    Copiar link
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={inviting}
                    onClick={handleInvite}
                  >
                    {inviting ? "Gerando…" : "Gerar link para outra pessoa"}
                  </Button>
                  {notice && (
                    <p role="status" className="m-0 text-muted-foreground">
                      {notice}
                    </p>
                  )}
                </>
              )}
              {inviteError && (
                <p role="alert" className="m-0 text-destructive">
                  {inviteError}
                </p>
              )}
            </section>
          )}

          <h2 className="mb-2 font-display text-xl font-semibold">
            Adicionar pessoa sem login
          </h2>
          <form onSubmit={handleAddPerson} className="mb-6 flex flex-col gap-2">
            <label htmlFor="person-name" className="font-semibold">
              Nome da pessoa
            </label>
            <Input
              id="person-name"
              maxLength={80}
              value={personName}
              onChange={(e) => setPersonName(e.target.value)}
            />
            {addError && (
              <p role="alert" className="m-0 text-destructive">
                {addError}
              </p>
            )}
            <Button
              type="submit"
              variant="outline"
              disabled={adding || !personName.trim()}
            >
              {adding ? "Adicionando…" : "Adicionar pessoa"}
            </Button>
          </form>

          <section className="flex flex-col gap-2">
            {leaveError && (
              <p role="alert" className="m-0 text-destructive">
                {leaveError}
              </p>
            )}
            {confirmLeave ? (
              <>
                <p className="m-0">Sair deste grupo?</p>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={leaving}
                  onClick={handleLeave}
                >
                  {leaving ? "Saindo…" : "Sim, sair do grupo"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={leaving}
                  onClick={() => setConfirmLeave(false)}
                >
                  Cancelar
                </Button>
              </>
            ) : (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setLeaveError(null);
                  setConfirmLeave(true);
                }}
              >
                Sair do grupo
              </Button>
            )}
          </section>
        </>
      )}
    </main>
  );
}
