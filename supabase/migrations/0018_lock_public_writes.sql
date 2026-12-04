-- 0018 (phase 1, appliquee le 04/12/2026) : ferme a la cle publique (anon)
-- tout ce que le serveur ecrit deja avec la cle service role.

-- Journal d'activite : n'etait lisible par TOUT LE MONDE (IP, appareils, identites).
drop policy if exists "activity_logs readable by anon" on public.activity_logs;
revoke all on public.activity_logs from anon;

-- Cache Strava : lecture publique conservee, ecriture reservee au serveur.
drop policy if exists "strava_cache_all" on public.strava_cache;
drop policy if exists "strava_cache_insert_public" on public.strava_cache;
drop policy if exists "strava_cache_update_public" on public.strava_cache;
revoke insert, update, delete, truncate on public.strava_cache from anon, authenticated;

-- Sondages : lecture conservee, ecriture reservee au serveur.
drop policy if exists "Allow all on polls" on public.polls;
drop policy if exists "Allow all on poll_options" on public.poll_options;
drop policy if exists "Allow all on poll_votes" on public.poll_votes;
drop policy if exists "Allow insert for all on polls" on public.polls;
drop policy if exists "Allow update for all on polls" on public.polls;
drop policy if exists "Allow delete for all on polls" on public.polls;
drop policy if exists "Allow insert for all on poll_options" on public.poll_options;
drop policy if exists "Allow update for all on poll_options" on public.poll_options;
drop policy if exists "Allow delete for all on poll_options" on public.poll_options;
drop policy if exists "Allow insert for all on poll_votes" on public.poll_votes;
drop policy if exists "Allow update for all on poll_votes" on public.poll_votes;
drop policy if exists "Allow delete for all on poll_votes" on public.poll_votes;
create policy "polls readable by anyone" on public.polls for select using (true);
create policy "poll_options readable by anyone" on public.poll_options for select using (true);
-- Temporaire : supprimee par 0019 une fois le nouveau code deploye.
create policy "poll_votes readable temp" on public.poll_votes for select using (true);
revoke insert, update, delete, truncate on public.polls, public.poll_options, public.poll_votes from anon, authenticated;
