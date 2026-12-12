import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  ApiError,
  UnauthorizedError,
  acceptInvite,
  lookupInvite,
  me,
  type InviteAccepted,
  type InviteInfo,
  type InviteSignup,
} from "../api";
import { Login } from "./Login";

type Props = {
  token: string;
  // Quem está logado agora (null: sem sessão).
  username: string | null;
  onLoggedIn: (username: string) => void;
  // Rejeita se a sessão não foi encerrada.
  onLogout: () => Promise<void>;
  onAccepted: (result: InviteAccepted) => void;
  onDismiss: () => void;
};

type Lookup =
  | { status: "loading" }
  | { status: "ok"; info: InviteInfo }
  | { status: "dead" }
  | { status: "error"; message: string };

const DEAD_MESSAGE =
  "Este convite não vale mais. Peça um link novo a quem te convidou.";
const NETWORK_MESSAGE = "Sem conexão com o servidor. Tente de novo.";
const MIN_PASSWORD = 8;

function isDead(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    (err.status === 404 || err.status === 410 || err.status === 422)
  );
}

async function currentUsername(): Promise<string | null> {
  try {
    return (await me()).username;
  } catch (err) {
    if (err instanceof UnauthorizedError) return null;
    throw err;
  }
}

function errorMessage(err: unknown): string {
  return err instanceof ApiError ? err.message : NETWORK_MESSAGE;
}

export function AcceptInvite({
  token,
  username,
  onLoggedIn,
  onLogout,
  onAccepted,
  onDismiss,
}: Props) {
  const [lookup, setLookup] = useState<Lookup>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [showLogin, setShowLogin] = useState(false);
  const [dead, setDead] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryable, setRetryable] = useState(false);
  const [signupUsername, setSignupUsername] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const busy = useRef(false);

  useEffect(() => {
    let active = true;
    lookupInvite(token)
      .then((info) => {
        if (active) setLookup({ status: "ok", info });
      })
      .catch((err) => {
        if (!active) return;
        setLookup(
          isDead(err)
            ? { status: "dead" }
            : { status: "error", message: errorMessage(err) },
        );
      });
    return () => {
      active = false;
    };
  }, [token, attempt]);

  async function submit(signup?: InviteSignup) {
    if (busy.current) return;
    busy.current = true;
    setSubmitting(true);
    setError(null);
    setRetryable(false);
    try {
      if (signup) {
        // Se ainda há sessão (o app abriu sem rede, por exemplo), a API usaria
        // essa conta e ignoraria o cadastro: mostra quem está logado.
        const current = await currentUsername();
        if (current) {
          onLoggedIn(current);
          return;
        }
      }
      const result = await acceptInvite(token, signup);
      onAccepted(result);
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      if (!signup && isDead(err)) {
        setDead(true);
      } else if (signup && (status === 404 || status === 410)) {
        setDead(true);
      } else {
        setError(errorMessage(err));
        setRetryable(status === 429 || !(err instanceof ApiError));
      }
    } finally {
      busy.current = false;
      setSubmitting(false);
    }
  }

  async function handleLogout() {
    if (busy.current) return;
    busy.current = true;
    setSubmitting(true);
    setError(null);
    setRetryable(false);
    try {
      await onLogout();
    } catch {
      setError("Não deu para sair da conta. Tente de novo.");
    } finally {
      busy.current = false;
      setSubmitting(false);
    }
  }

  function handleSignup(e: FormEvent) {
    e.preventDefault();
    const base = { username: signupUsername.trim(), password };
    void submit(
      lookup.status === "ok" && lookup.info.person_name
        ? base
        : { ...base, name: name.trim() },
    );
  }

  if (lookup.status === "loading") {
    return (
      <p className="p-4 text-center text-muted-foreground">
        Abrindo o convite…
      </p>
    );
  }

  if (lookup.status === "dead" || dead) {
    return (
      <main className="mx-auto max-w-[400px] px-4 py-8">
        <h1 className="mb-4 font-display text-3xl font-semibold">Nico</h1>
        <p role="alert" className="mb-4 text-destructive">
          {DEAD_MESSAGE}
        </p>
        <Button type="button" size="lg" className="w-full" onClick={onDismiss}>
          Continuar
        </Button>
      </main>
    );
  }

  if (lookup.status === "error") {
    return (
      <main className="mx-auto max-w-[400px] px-4 py-8">
        <h1 className="mb-4 font-display text-3xl font-semibold">Nico</h1>
        <p role="alert" className="mb-4 text-destructive">
          {lookup.message}
        </p>
        <div className="flex flex-col gap-2">
          <Button
            type="button"
            size="lg"
            onClick={() => {
              setLookup({ status: "loading" });
              setAttempt((n) => n + 1);
            }}
          >
            Tentar de novo
          </Button>
          <Button type="button" variant="outline" onClick={onDismiss}>
            Agora não
          </Button>
        </div>
      </main>
    );
  }

  const { info } = lookup;
  const title = `${info.invited_by} te convidou para ${info.group_name}`;
  const linkedName = info.person_name || null;

  if (username && linkedName) {
    return (
      <main className="mx-auto max-w-[400px] px-4 py-8">
        <h1 className="mb-2 font-display text-3xl font-semibold">{title}</h1>
        <p className="mb-4 text-muted-foreground">
          Este convite é para criar a conta de {linkedName}. Para usar o link,
          saia da conta atual ({username}).
        </p>
        {error && (
          <p role="alert" className="mb-2 text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-col gap-2">
          <Button
            type="button"
            size="lg"
            className="min-h-11"
            disabled={submitting}
            onClick={() => void handleLogout()}
          >
            {submitting ? "Saindo…" : "Sair e criar a conta"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="min-h-11"
            disabled={submitting}
            onClick={onDismiss}
          >
            Agora não
          </Button>
        </div>
      </main>
    );
  }

  if (username) {
    return (
      <main className="mx-auto max-w-[400px] px-4 py-8">
        <h1 className="mb-2 font-display text-3xl font-semibold">{title}</h1>
        <p className="mb-4 text-muted-foreground">
          Você vai entrar como {username}.
        </p>
        {error && (
          <p role="alert" className="mb-2 text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-col gap-2">
          <Button
            type="button"
            size="lg"
            disabled={submitting}
            onClick={() => void submit()}
          >
            {submitting
              ? "Entrando…"
              : retryable
                ? "Tentar de novo"
                : "Entrar no grupo"}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={() => void handleLogout()}
          >
            Usar outra conta
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={submitting}
            onClick={onDismiss}
          >
            Agora não
          </Button>
        </div>
      </main>
    );
  }

  if (showLogin && !linkedName) {
    return (
      <Login
        onLoggedIn={onLoggedIn}
        footer={
          <Button
            type="button"
            variant="ghost"
            className="mt-2 w-full"
            onClick={() => setShowLogin(false)}
          >
            Criar uma conta nova
          </Button>
        }
      />
    );
  }

  return (
    <main className="mx-auto max-w-[400px] px-4 py-8">
      <h1 className="mb-2 font-display text-3xl font-semibold">{title}</h1>
      <p className="mb-4 text-muted-foreground">
        {linkedName
          ? `Você vai entrar como ${linkedName}. Escolha um usuário e uma senha.`
          : "Crie sua conta para entrar no grupo."}
      </p>
      <form onSubmit={handleSignup} className="flex flex-col gap-2">
        <label htmlFor="signup-username" className="font-semibold">
          Usuário
        </label>
        <Input
          id="signup-username"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          required
          minLength={3}
          maxLength={40}
          pattern="\S+"
          title="De 3 a 40 caracteres, sem espaços."
          value={signupUsername}
          onChange={(e) => setSignupUsername(e.target.value)}
        />
        {!linkedName && (
          <>
            <label htmlFor="signup-name" className="font-semibold">
              Seu nome
            </label>
            <Input
              id="signup-name"
              name="name"
              autoComplete="name"
              required
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </>
        )}
        <label htmlFor="signup-password" className="font-semibold">
          Senha
        </label>
        <Input
          id="signup-password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={MIN_PASSWORD}
          maxLength={128}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <p className="m-0 text-sm text-muted-foreground">
          A senha precisa ter pelo menos {MIN_PASSWORD} caracteres.
        </p>
        {error && (
          <p role="alert" className="m-0 text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" size="lg" disabled={submitting}>
          {submitting
            ? "Criando…"
            : retryable
              ? "Tentar de novo"
              : "Criar conta e entrar"}
        </Button>
        {!linkedName && (
          <Button
            type="button"
            variant="ghost"
            disabled={submitting}
            onClick={() => setShowLogin(true)}
          >
            Já tenho conta
          </Button>
        )}
      </form>
    </main>
  );
}
