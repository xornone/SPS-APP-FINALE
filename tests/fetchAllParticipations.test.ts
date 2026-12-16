import { it, expect } from "vitest";
import { fetchAllParticipations } from "../lib/queries";

it("lit toutes les inscriptions au-delà du plafond de 1000 lignes de Supabase", async () => {
  const rows = Array.from({ length: 2345 }, (_, i) => ({ id: String(i) }));
  const q: any = {
    select: () => q,
    order: () => q,
    range: (a: number, b: number) => Promise.resolve({ data: rows.slice(a, Math.min(b + 1, a + 1000)), error: null }),
    // sans .range(), PostgREST coupe à 1000
    then: (ok: any) => Promise.resolve({ data: rows.slice(0, 1000), error: null }).then(ok),
  };
  const all = await fetchAllParticipations({ from: () => q } as any);
  expect(all).toHaveLength(2345);
});
