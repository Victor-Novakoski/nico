export type Theme = {
  id: string;
  name: string;
  // Cor da barra do navegador: a mesma do fundo (--bg) do tema.
  barColor: string;
  // Baixa a fonte do tema. O Noturno não precisa: vem no CSS principal.
  loadFont?: () => Promise<unknown>;
};

const NOTURNO: Theme = { id: "noturno", name: "Noturno", barColor: "#13110E" };

export const THEMES: Theme[] = [NOTURNO];

// Também lida pelo script de `index.html`, antes do React.
export const STORAGE_KEY = "nico.theme";

export function findTheme(id: string | null): Theme {
  return THEMES.find((theme) => theme.id === id) ?? NOTURNO;
}

export function readTheme(): string {
  try {
    return findTheme(localStorage.getItem(STORAGE_KEY)).id;
  } catch {
    return NOTURNO.id;
  }
}

export function applyTheme(id: string): void {
  const theme = findTheme(id);
  document.documentElement.dataset.theme = theme.id;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", theme.barColor);
  // Sem rede a fonte não vem: fica a reserva do CSS.
  theme.loadFont?.().catch(() => {});
}

export function chooseTheme(id: string): void {
  const theme = findTheme(id);
  applyTheme(theme.id);
  try {
    localStorage.setItem(STORAGE_KEY, theme.id);
  } catch {
    // sem armazenamento: o tema vale só até recarregar
  }
}
