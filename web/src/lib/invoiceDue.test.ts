import { describe, expect, it } from "vitest";
import { dueDateFor } from "./invoiceDue";

const on = (y: number, m: number, d: number) => new Date(y, m - 1, d);

describe("dueDateFor", () => {
  it.each([
    [6, 12, on(2026, 12, 23), on(2027, 1, 12)],
    [12, 6, on(2026, 12, 23), on(2027, 2, 6)],
    [30, 6, on(2026, 12, 23), on(2027, 1, 6)],
    [23, 30, on(2026, 12, 23), on(2027, 1, 30)], // no dia do fechamento: a seguinte
    [24, 30, on(2026, 12, 23), on(2026, 12, 30)],
    [31, 10, on(2026, 2, 27), on(2026, 3, 10)], // 31 em fevereiro é o último dia
    [28, 31, on(2026, 1, 30), on(2026, 2, 28)],
  ])("fecha %i, vence %i", (closing, due, purchase, expected) => {
    expect(dueDateFor(closing, due, purchase)).toEqual(expected);
  });

  it("dia inválido não mostra nada", () => {
    expect(dueDateFor(0, 5, on(2026, 12, 23))).toBeNull();
    expect(dueDateFor(NaN, 5, on(2026, 12, 23))).toBeNull();
    expect(dueDateFor(5, 32, on(2026, 12, 23))).toBeNull();
  });
});
