export type Theme = {
  id: string;
  name: string;
  // Cor da barra do navegador: a mesma do fundo (--bg) do tema.
  barColor: string;
  // Baixa a fonte do tema. Sem ela, o tema só usa as do CSS principal.
  loadFont?: () => Promise<unknown>;
};

const NOTURNO: Theme = { id: "noturno", name: "Noturno", barColor: "#13110E" };

export const THEMES: Theme[] = [
  NOTURNO,
  {
    id: "abissal",
    name: "Abissal",
    barColor: "#06141B",
    loadFont: () => import("./fonts/theme-abissal.css"),
  },
  {
    id: "fliperama",
    name: "Fliperama",
    barColor: "#140B1C",
    loadFont: () => import("./fonts/theme-fliperama.css"),
  },
  {
    id: "floresta",
    name: "Floresta",
    barColor: "#0E1712",
    loadFont: () => import("./fonts/theme-floresta.css"),
  },
  {
    id: "risografia",
    name: "Risografia",
    barColor: "#10131F",
    loadFont: () => import("./fonts/theme-risografia.css"),
  },
  {
    id: "papel",
    name: "Papel",
    barColor: "#F6F1E7",
  },
];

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
