-- 0019 (phase 2) : A APPLIQUER APRES le deploiement du code qui lit les votes
-- et les idees avec la cle service role (lib/pollsStorage.ts, lib/suggestionsStorage.ts).

-- Votes : noms + jetons de vote, plus lisibles avec la cle publique.
drop policy if exists "poll_votes readable temp" on public.poll_votes;
drop policy if exists "Allow select for all on poll_votes" on public.poll_votes;
revoke all on public.poll_votes from anon, authenticated;

-- Boite a idees : emails et noms, plus rien d'accessible avec la cle publique.
drop policy if exists "Allow select for all" on public.suggestions;
drop policy if exists "Allow insert for all" on public.suggestions;
drop policy if exists "Allow update for all" on public.suggestions;
drop policy if exists "Allow delete for all" on public.suggestions;
revoke all on public.suggestions from anon, authenticated;
