import { describe, it, expect, vi, beforeEach } from "vitest";

// Faux client Supabase : chaque requête renvoie la réponse prévue pour "table.operation".
const answers: Record<string, { data?: unknown; error?: unknown }> = {};
const calls: string[] = [];
const upload = vi.fn();
function from(table: string) {
  let op = "select";
  const q: any = {
    then: (ok: any, ko: any) => {
      calls.push(`${table}.${op}`);
      return Promise.resolve({ data: null, error: null, ...answers[`${table}.${op}`] }).then(ok, ko);
    },
  };
  for (const m of ["select", "eq", "in", "order", "maybeSingle"]) q[m] = () => q;
  for (const m of ["insert", "upsert", "update", "delete"]) q[m] = () => ((op = m), q);
  return q;
}
const storage = {
  from: () => ({
    upload,
    getPublicUrl: (p: string) => ({ data: { publicUrl: `https://cdn.test/${p}` } }),
  }),
};
vi.mock("../lib/supabase/admin", () => ({ createAdminClient: () => ({ from, storage }) }));
vi.mock("../lib/webpush", () => ({ sendPushToAll: vi.fn() }));
vi.mock("fs", () => {
  const fs = {
    existsSync: () => false,
    accessSync: () => {},
    mkdirSync: () => {},
    writeFileSync: () => {},
    readFileSync: () => "",
    constants: {},
  };
  return { ...fs, default: fs };
});

import { submitPollVote, deletePollVote, createPoll } from "../lib/pollsStorage";

const vote = { poll_id: "p1", voter_name: "Jean Test", voter_token: "t1", selected_option_ids: ["o1"] };

describe("sondages avec Supabase", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
    for (const k of Object.keys(answers)) delete answers[k];
    calls.length = 0;
    upload.mockReset().mockResolvedValue({ error: null });
    answers["polls.select"] = { data: { is_closed: false, allow_multiple: false } };
    answers["poll_options.select"] = { data: [{ id: "o1" }, { id: "o2" }] };
    answers["poll_votes.select"] = { data: [] };
    answers["poll_votes.upsert"] = { data: [{ id: "v1" }] };
  });

  it("enregistre un vote valide", async () => {
    await expect(submitPollVote(vote)).resolves.toMatchObject({ ok: true });
    expect(calls).toContain("poll_votes.upsert");
  });

  it("refuse un vote sur un sondage clôturé en base", async () => {
    answers["polls.select"] = { data: { is_closed: true, allow_multiple: false } };
    await expect(submitPollVote(vote)).rejects.toThrow(/clôturé/);
    expect(calls).not.toContain("poll_votes.upsert");
  });

  it("refuse de supprimer un vote sur un sondage clôturé en base", async () => {
    answers["polls.select"] = { data: { is_closed: true, allow_multiple: false } };
    await expect(deletePollVote({ poll_id: "p1", voter_token: "t1" })).rejects.toThrow(/clôturé/);
    expect(calls).not.toContain("poll_votes.delete");
  });

  it("refuse une option d'un autre sondage", async () => {
    await expect(submitPollVote({ ...vote, selected_option_ids: ["ailleurs"] })).rejects.toThrow(/invalide/);
  });

  it("remonte l'erreur si la base refuse le vote, sans effacer l'ancien", async () => {
    answers["poll_votes.select"] = { data: [{ id: "old", voter_name: "Jean Test", voter_token: "t1" }] };
    answers["poll_votes.upsert"] = { error: { message: "boom" } };
    await expect(submitPollVote(vote)).rejects.toThrow(/pas pu être enregistré/);
    expect(calls).not.toContain("poll_votes.delete");
  });

  it("envoie la photo dans Storage et ne garde que son URL", async () => {
    const poll = await createPoll({
      question: "Photo ?",
      allow_multiple: false,
      options: ["Oui"],
      image_url: "data:image/jpeg;base64,/9j/4AAQ",
    });
    expect(upload).toHaveBeenCalledOnce();
    expect(poll.image_url).toMatch(/^https:\/\/cdn\.test\/polls\/.+\.jpg$/);
  });
});
