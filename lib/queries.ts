import type { SupabaseClient } from "@supabase/supabase-js";
import type { Participation, Ride, RideComment } from "./types";

// Colonnes légères pour les listes (Accueil, Classement, Admin). Exclut
// route_points et route_elevations qui représentent ~98% du payload (~1,4 Mo de coordonnées GPS).
export const RIDE_SUMMARY_COLUMNS =
  "id, title, description, ride_date, ride_time, place, place_url, distance_km, elevation_gain_m, strava_url, show_safety_notice, gpx_path, created_by, created_at, updated_at, ride_groups(*)";

export async function fetchRides(supabase: SupabaseClient): Promise<Ride[]> {
  const { data, error } = await supabase
    .from("rides")
    .select(RIDE_SUMMARY_COLUMNS)
    .order("ride_date", { ascending: true });
  if (error) throw error;
  return (data || []) as unknown as Ride[];
}

export async function fetchRide(supabase: SupabaseClient, id: string): Promise<Ride | null> {
  const { data, error } = await supabase
    .from("rides")
    .select("*, ride_groups(*)")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data as unknown as Ride | null;
}

// Lit la vue publique ride_participants (jamais la table participations
// directement : elle porte le client_token, qui ne doit pas fuiter).
export async function fetchParticipationsForRide(
  supabase: SupabaseClient,
  rideId: string
): Promise<Participation[]> {
  const { data, error } = await supabase
    .from("ride_participants")
    .select("*")
    .eq("ride_id", rideId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data || []) as unknown as Participation[];
}

export async function fetchAllParticipations(supabase: SupabaseClient): Promise<Participation[]> {
  // PostgREST plafonne une réponse à 1000 lignes : lecture par pages.
  const all: Participation[] = [];
  for (;;) {
    const { data, error } = await supabase
      .from("ride_participants")
      .select("*")
      .order("id")
      .range(all.length, all.length + 999);
    if (error) throw error;
    if (!data?.length) return all;
    all.push(...(data as unknown as Participation[]));
  }
}

// Lit la vue publique ride_comment_feed (jamais la table ride_comments
// directement : elle porte le client_token, qui ne doit pas fuiter).
export async function fetchCommentsForRide(supabase: SupabaseClient, rideId: string): Promise<RideComment[]> {
  const { data, error } = await supabase
    .from("ride_comment_feed")
    .select("*")
    .eq("ride_id", rideId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return (data || []) as unknown as RideComment[];
}
