import { it, expect } from "vitest";
import { withTimeout } from "../lib/weather";

it("rend la valeur si elle arrive à temps, null si c'est trop long ou en erreur", async () => {
  await expect(withTimeout(Promise.resolve("ok"), 50)).resolves.toBe("ok");
  await expect(withTimeout(new Promise(() => {}), 10)).resolves.toBeNull();
  await expect(withTimeout(Promise.reject(new Error("x")), 50)).resolves.toBeNull();
});
