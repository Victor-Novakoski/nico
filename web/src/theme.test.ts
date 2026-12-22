import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  STORAGE_KEY,
  THEMES,
  applyTheme,
  chooseTheme,
  readTheme,
} from "./theme";

const html = readFileSync(resolve(__dirname, "../index.html"), "utf8");
const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1];

function barColor() {
  return document
    .querySelector('meta[name="theme-color"]')!
    .getAttribute("content");
}

beforeEach(() => {
  document.head.innerHTML = '<meta name="theme-color" content="">';
});

afterEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});

describe("tema", () => {
  it("escolher aplica data-theme, a cor da barra e salva", () => {
    for (const theme of THEMES) {
      chooseTheme(theme.id);
      expect(document.documentElement.dataset.theme).toBe(theme.id);
      expect(barColor()).toBe(theme.barColor);
      expect(readTheme()).toBe(theme.id);
    }
  });

  it("id desconhecido cai no Noturno", () => {
    localStorage.setItem(STORAGE_KEY, "nao-existe");
    expect(readTheme()).toBe("noturno");
    applyTheme("nao-existe");
    expect(document.documentElement.dataset.theme).toBe("noturno");
  });

  it("o script do index.html mantém o tema salvo ao recarregar", () => {
    for (const theme of THEMES) {
      localStorage.setItem(STORAGE_KEY, theme.id);
      delete document.documentElement.dataset.theme;
      new Function(script)();
      expect(document.documentElement.dataset.theme).toBe(theme.id);
      expect(barColor()).toBe(theme.barColor);
    }
  });

  it("o script do index.html ignora id desconhecido", () => {
    localStorage.setItem(STORAGE_KEY, "nao-existe");
    new Function(script)();
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });
});
