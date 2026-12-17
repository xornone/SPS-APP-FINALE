import { createPublicClient } from "@/lib/supabase/publicClient";
import { fetchRide } from "@/lib/queries";
import { buildRideIcs } from "@/lib/ics";
import { cleanVisibleDescription } from "@/lib/captain";
import { cleanRideTitle } from "@/lib/rideGroup";
import { shortRideCode } from "@/lib/shortLink";
import { estimateRideDurationMinutes } from "@/lib/weather";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const ride = await fetchRide(createPublicClient(), params.id);
  if (!ride) return new Response("Sortie introuvable", { status: 404 });

  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://spsapp2.vercel.app";
  const groups = (ride.ride_groups || []).map((g) => g.group_level);
  const ics = buildRideIcs({
    uid: ride.id,
    date: ride.ride_date,
    time: ride.ride_time,
    durationMin: estimateRideDurationMinutes(ride.distance_km, ride.elevation_gain_m, groups),
    title: `SPS · ${cleanRideTitle(ride.title)}`,
    location: ride.place,
    description: cleanVisibleDescription(ride.description),
    url: `${siteUrl}/s/${shortRideCode(ride.id)}`,
  });

  return new Response(ics, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `inline; filename="sortie-sps.ics"`,
      "Cache-Control": "no-store",
    },
  });
}
