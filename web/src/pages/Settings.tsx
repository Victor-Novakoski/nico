import { useEffect, useState } from "react";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  ApiError,
  getSettings,
  listPaymentMethods,
  updateSettings,
  type Kind,
  type PaymentMethod,
  type Settings as SettingsData,
  type SettingsPatch,
} from "../api";

const KIND_LABELS: Record<Kind, string> = {
  credito: "Crédito",
  debito: "Débito",
  pix: "Pix",
  dinheiro: "Dinheiro",
};

const CARD =
  "flex flex-col gap-2 rounded-[22px] border border-border bg-card p-[18px]";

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
  const [saving, setSaving] = useState(false);
  // O recado aparece no bloco que a pessoa mexeu.
  const [notice, setNotice] = useState<{
    field: keyof SettingsData;
    error: string | null;
  } | null>(null);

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

  async function save(field: keyof SettingsData, patch: SettingsPatch) {
    setSaving(true);
    setNotice(null);
    try {
      setSettings(await updateSettings(patch));
      setNotice({ field, error: null });
    } catch (err) {
      setNotice({ field, error: errorMessage(err) });
    }
    setSaving(false);
  }

  function noticeFor(field: keyof SettingsData) {
    if (notice?.field !== field) return null;
    return notice.error ? (
      <p role="alert" className="m-0 text-sm text-destructive">
        {notice.error}
      </p>
    ) : (
      <p role="status" className="m-0 text-sm text-muted-foreground">
        Salvo.
      </p>
    );
  }

  return (
    <main className="mx-auto max-w-[480px] px-6 pt-7 pb-24">
      <h1 className="m-0 mb-5 font-display text-[32px] leading-tight font-medium tracking-[-0.01em]">
        Configurações
      </h1>
      {loading ? (
        <p>Carregando…</p>
      ) : error ? (
        <p role="alert" className="m-0 text-destructive">
          {error}
        </p>
      ) : (
        <div className="flex flex-col gap-3.5">
          <section className={CARD}>
            <label htmlFor="default-method" className="font-semibold">
              Meio principal
            </label>
            <p className="m-0 text-sm text-muted-foreground">
              Usado quando a frase não diz o meio.
            </p>
            <Select
              id="default-method"
              value={settings?.default_method_id ?? NONE}
              disabled={saving}
              onChange={(e) =>
                void save("default_method_id", {
                  default_method_id:
                    e.target.value === NONE ? null : e.target.value,
                })
              }
            >
              <option value={NONE}>Nenhum</option>
              {methods.map((m) => (
                <option key={m.id} value={m.id}>
                  {`${m.name} · ${KIND_LABELS[m.kind]}`}
                </option>
              ))}
            </Select>
            {noticeFor("default_method_id")}
          </section>

          <section className={CARD}>
            <div className="flex min-h-11 items-center justify-between gap-3">
              <label htmlFor="ai-enabled" className="font-semibold">
                Usar IA
              </label>
              <Switch
                id="ai-enabled"
                aria-describedby="ai-enabled-help"
                className="relative after:absolute after:-inset-2 after:content-['']"
                checked={settings?.ai_enabled ?? false}
                disabled={saving}
                onCheckedChange={(on) =>
                  void save("ai_enabled", { ai_enabled: on })
                }
              />
            </div>
            <div
              id="ai-enabled-help"
              className="flex flex-col gap-2 text-sm text-muted-foreground"
            >
              <p className="m-0">
                Libera o microfone e entende frases mais soltas. Você continua
                conferindo tudo antes de valer.
              </p>
              <p className="m-0">
                Ligada, um serviço de IA de fora recebe o áudio e as frases que
                o app não entende sozinho, junto com os nomes dos seus meios de
                pagamento, das categorias e das pessoas da casa. Desligada, nada
                disso sai do app.
              </p>
            </div>
            {noticeFor("ai_enabled")}
          </section>
        </div>
      )}
    </main>
  );
}
