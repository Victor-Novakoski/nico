import { afterEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { THEMES, readTheme } from "../theme";
import { Appearance } from "./Appearance";

afterEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});

describe("Appearance", () => {
  it("mostra uma miniatura por tema, com o atual marcado", () => {
    render(<Appearance />);
    expect(screen.getAllByRole("button")).toHaveLength(THEMES.length);
    expect(screen.getByRole("button", { name: "Noturno" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("tocar aplica o tema na hora e salva", () => {
    render(<Appearance />);
    for (const theme of THEMES) {
      const button = screen.getByRole("button", { name: theme.name });
      fireEvent.click(button);
      expect(button).toHaveAttribute("aria-pressed", "true");
      expect(document.documentElement.dataset.theme).toBe(theme.id);
      expect(readTheme()).toBe(theme.id);
    }
  });
});
