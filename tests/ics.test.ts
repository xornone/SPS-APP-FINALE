import { describe, expect, it } from "vitest";
import { buildRideIcs } from "@/lib/ics";

describe("buildRideIcs", () => {
  const ics = buildRideIcs({
    uid: "abc",
    date: "2026-12-20",
    time: "09:00:00",
    durationMin: 150,
    title: "SPS · Boucle, vallée; Chevreuse",
    location: "Parking du lac",
    description: "Ligne 1\nLigne 2",
    url: "https://x.test/s/1",
  });

  it("met l'heure de départ à Paris et la durée", () => {
    expect(ics).toContain("DTSTART;TZID=Europe/Paris:20261220T090000\r\n");
    expect(ics).toContain("DURATION:PT150M\r\n");
  });

  it("échappe virgules, points-virgules et retours à la ligne", () => {
    expect(ics).toContain("SUMMARY:SPS · Boucle\\, vallée\; Chevreuse\r\n");
    expect(ics).toContain("DESCRIPTION:Ligne 1\\nLigne 2\\n\\nhttps://x.test/s/1\r\n");
  });
});
