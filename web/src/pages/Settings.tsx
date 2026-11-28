import { useEffect, useState } from "react";
import { Select } from "@/components/ui/select";
import {
  ApiError,
  getSettings,
  listPaymentMethods,
  updateSettings,
  type Kind,
  type PaymentMethod,
  type Settings as SettingsData,
} from "../api";

const KIND_LABELS: Record<Kind, string> = {
  credito: "Crédito",
  debito: "Débito",
  pix: "Pix",
  dinheiro: "Dinheiro",
};

// Valor da opção "Nenhum" no select; vira null ao salvar.
const NONE = "";

function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : "Sem conexão com o servidor. Tente de novo.";
}

export function Settings() {
  const [settings, setSettings] = useState<SettingsData | null>(null);
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([getSettings(), listPaymentMethods()])
      .then(([s, ms]) => {
        if (!active) return;
        setSettings(s);
        setMethods(ms);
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

  async function handleDefaultChange(value: string) {
    const defaultMethodId = value === NONE ? null : value;
    setSaved(false);
    setSaveError(null);
    try {
      const updated = await updateSettings({
        default_method_id: defaultMethodId,
      });
      setSettings(updated);
      setSaved(true);
    } catch (err) {
      setSaveError(errorMessage(err));
    }
  }

  return (
    <main className="mx-auto max-w-[480px] p-4 pb-24">
      <h1 className="mb-4 font-display text-3xl font-semibold">
        Configurações
      </h1>
      {loading ? (
        <p>Carregando…</p>
      ) : error ? (
        <p role="alert" className="m-0 text-destructive">
          {error}
        </p>
      ) : (
        <section className="flex flex-col gap-2">
          <p className="my-1 text-muted-foreground">
            Usado quando a frase não diz o meio.
          </p>
          <label htmlFor="default-method" className="font-semibold">
            Meio principal
          </label>
          <Select
            id="default-method"
            value={settings?.default_method_id ?? NONE}
            onChange={(e) => handleDefaultChange(e.target.value)}
          >
            <option value={NONE}>Nenhum</option>
            {methods.map((m) => (
              <option key={m.id} value={m.id}>
                {`${m.name} · ${KIND_LABELS[m.kind]}`}
              </option>
            ))}
          </Select>
          {saved && (
            <p role="status" className="m-0">
              Salvo.
            </p>
          )}
          {saveError && (
            <p role="alert" className="m-0 text-destructive">
              {saveError}
            </p>
          )}
        </section>
      )}
    </main>
  );
}
