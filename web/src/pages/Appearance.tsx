import { useState } from "react";
import { THEMES, chooseTheme, readTheme } from "../theme";

const FIELD_COLORS = ["bg-valor", "bg-oque", "bg-meio", "bg-parcelas"];

export function Appearance() {
  const [selected, setSelected] = useState(readTheme);

  return (
    <main className="mx-auto max-w-[480px] p-4 pb-24">
      <h1 className="mb-4 font-display text-3xl font-semibold">Aparência</h1>
      <div className="grid grid-cols-2 gap-3">
        {THEMES.map((theme) => (
          <button
            key={theme.id}
            type="button"
            aria-pressed={selected === theme.id}
            className="rounded-lg border-2 border-transparent p-1 aria-pressed:border-primary"
            onClick={() => {
              chooseTheme(theme.id);
              setSelected(theme.id);
            }}
          >
            {/* data-theme aqui faz a miniatura usar as cores daquele tema. */}
            <span
              data-theme={theme.id}
              className="flex flex-col items-start gap-2 rounded-md border border-line bg-bg p-3 font-sans text-text"
            >
              <span className="text-sm">{theme.name}</span>
              <span
                aria-hidden="true"
                className="font-display text-2xl font-semibold text-valor"
              >
                R$ 42,90
              </span>
              <span aria-hidden="true" className="flex gap-1.5">
                {FIELD_COLORS.map((color) => (
                  <span
                    key={color}
                    className={`size-4 rounded-full ${color}`}
                  />
                ))}
              </span>
            </span>
          </button>
        ))}
      </div>
    </main>
  );
}
