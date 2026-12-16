import fs from "fs";
import path from "path";
import crypto from "crypto";
import { createPublicClient } from "./supabase/publicClient";
import { createAdminClient } from "./supabase/admin";
import { sendPushToAll } from "./webpush";
import { getCanonicalVoterKey, getCanonicalDisplayName } from "./voterCanonical";

export interface VoterDetail {
  name: string;
  voted_at: string;
}

export interface PollOption {
  id: string;
  poll_id: string;
  title: string;
  position: number;
  votes_count: number;
  voters?: VoterDetail[]; // Présent UNIQUEMENT pour les admins connectés
}

export interface Poll {
  id: string;
  question: string;
  description: string | null;
  image_url?: string | null;
  allow_multiple: boolean;
  is_closed: boolean;
  created_at: string;
  created_by?: string | null;
  options: PollOption[];
  total_votes: number;
  total_voters: number;
  user_voted_options?: string[]; // IDs des options cochées par le visiteur actuel
  user_voter_name?: string | null;
}

export interface RawPollVote {
  id: string;
  poll_id: string;
  option_id: string;
  voter_name: string;
  voter_token: string;
  created_at: string;
}

interface LocalStoreData {
  polls: Array<{
    id: string;
    question: string;
    description: string | null;
    image_url?: string | null;
    allow_multiple: boolean;
    is_closed: boolean;
    created_at: string;
    created_by?: string | null;
  }>;
  options: Array<{
    id: string;
    poll_id: string;
    title: string;
    position: number;
  }>;
  votes: RawPollVote[];
}

function getDbClient() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) return null;
  try {
    return createAdminClient();
  } catch {
    try {
      return createPublicClient();
    } catch {
      return null;
    }
  }
}

async function storeImage<T extends string | null | undefined>(image: T): Promise<T | string> {
  const match = image?.match(/^data:image\/(jpeg|png|webp);base64,(.+)$/);
  const db = match ? getDbClient() : null;
  if (!match || !db) return image;
  const file = `polls/${crypto.randomUUID()}.${match[1] === "jpeg" ? "jpg" : match[1]}`;
  const bucket = db.storage.from("gpx");
  const { error } = await bucket.upload(file, Buffer.from(match[2], "base64"), {
    contentType: `image/${match[1]}`,
    cacheControl: "31536000",
  });
  if (error) throw new Error(`La photo n'a pas pu être envoyée : ${error.message}`);
  return bucket.getPublicUrl(file).data.publicUrl;
}

function getFilePath(): string {
  try {
    // Si process.cwd() n'est pas inscriptible (comme sur Vercel serverless EROFS), basculer sur /tmp
    fs.accessSync(process.cwd(), fs.constants.W_OK);
    const dataDir = path.join(process.cwd(), "data");
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    return path.join(dataDir, "polls.json");
  } catch {
    return path.join("/tmp", "sps-polls.json");
  }
}

function readLocalStore(): LocalStoreData {
  try {
    const tmpPath = path.join("/tmp", "sps-polls.json");
    if (fs.existsSync(tmpPath)) {
      const raw = fs.readFileSync(tmpPath, "utf8");
      const data = JSON.parse(raw);
      if (Array.isArray(data.polls)) return data;
    }
    const localPath = path.join(process.cwd(), "data/polls.json");
    if (fs.existsSync(localPath)) {
      const raw = fs.readFileSync(localPath, "utf8");
      const data = JSON.parse(raw);
      if (Array.isArray(data.polls)) return data;
    }
  } catch {
    // Fallback silencieux
  }
  return { polls: [], options: [], votes: [] };
}

function writeLocalStore(data: LocalStoreData): void {
  const jsonStr = JSON.stringify(data, null, 2);
  // Toujours tenter /tmp en premier (seul dossier inscriptible sur Vercel serverless)
  try {
    fs.writeFileSync("/tmp/sps-polls.json", jsonStr, "utf8");
  } catch {}

  // Tenter le dossier local data/ si accessible en écriture
  try {
    const filePath = getFilePath();
    fs.writeFileSync(filePath, jsonStr, "utf8");
  } catch (err) {
    // Normal sur environnement en lecture seule Vercel
  }
}

/**
 * Récupère tous les sondages avec leurs options et compteurs.
 * Filtre de confidentialité strict : la liste détaillée des votants n'est transmise
 * QUE si `isAdmin` est à true.
 */
export async function getAllPolls(
  isAdmin: boolean = false,
  voterToken?: string
): Promise<Poll[]> {
  // 1. Essayer via Supabase
  try {
    // Clé service role : poll_votes (noms + jetons de vote) n'est plus lisible
    // avec la clé publique (voir migration 0018).
    const supabase = getDbClient();
    if (!supabase) throw new Error("Supabase non configuré");
    const { data: dbPolls, error: pollError } = await supabase
      .from("polls")
      .select("*")
      .order("created_at", { ascending: false });

    if (!pollError && dbPolls && dbPolls.length > 0) {
      const pollIds = dbPolls.map((p) => p.id);
      const { data: dbOptions } = await supabase
        .from("poll_options")
        .select("*")
        .in("poll_id", pollIds)
        .order("position", { ascending: true });

      const { data: dbVotes } = await supabase
        .from("poll_votes")
        .select("*")
        .in("poll_id", pollIds);

      const allVotes = (dbVotes || []) as RawPollVote[];
      const allOptions = dbOptions || [];

      return assemblePolls(dbPolls, allOptions, allVotes, isAdmin, voterToken);
    }
  } catch {
    // Failover silencieux sur le fichier local
  }

  // 2. Fallback sur le fichier JSON local
  const store = readLocalStore();
  return assemblePolls(store.polls, store.options, store.votes, isAdmin, voterToken);
}

function assemblePolls(
  polls: LocalStoreData["polls"],
  options: LocalStoreData["options"],
  votes: RawPollVote[],
  isAdmin: boolean,
  voterToken?: string
): Poll[] {
  return polls.map((p) => {
    const pollOptions = options
      .filter((o) => o.poll_id === p.id)
      .sort((a, b) => a.position - b.position);

    const rawPollVotes = votes.filter((v) => v.poll_id === p.id);

    // Déduplication robuste des votes par votant canonique (inversion, accents, alias) :
    // On trie par date décroissante pour retenir les votes les plus récents
    const sortedVotes = [...rawPollVotes].sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );

    const votesByVoter = new Map<string, RawPollVote[]>();
    for (const v of sortedVotes) {
      const vKey = getCanonicalVoterKey(v.voter_name) || v.voter_token;
      if (!votesByVoter.has(vKey)) {
        votesByVoter.set(vKey, []);
      }
      votesByVoter.get(vKey)!.push(v);
    }

    // Pour chaque votant :
    // - Choix unique : 1 seule option autorisée (la plus récente)
    // - Choix multiples : déduplication par option_id
    const deduplicatedPollVotes: RawPollVote[] = [];
    for (const [, vList] of votesByVoter.entries()) {
      if (!p.allow_multiple) {
        if (vList.length > 0) {
          deduplicatedPollVotes.push(vList[0]);
        }
      } else {
        const seenOptions = new Set<string>();
        for (const v of vList) {
          if (!seenOptions.has(v.option_id)) {
            seenOptions.add(v.option_id);
            deduplicatedPollVotes.push(v);
          }
        }
      }
    }

    // Nombre réel de votants uniques
    const totalVoters = votesByVoter.size;

    // Par jeton uniquement : reconnaître par le nom révélerait le vote de n'importe qui.
    const userVotes = deduplicatedPollVotes.filter(
      (v) => Boolean(voterToken) && v.voter_token === voterToken
    );
    const userVotedOptionIds = userVotes.map((v) => v.option_id);
    const currentUserName = userVotes.length > 0 ? getCanonicalDisplayName(userVotes[0].voter_name) : null;

    const formattedOptions: PollOption[] = pollOptions.map((opt) => {
      const optVotes = deduplicatedPollVotes.filter((v) => v.option_id === opt.id);
      const optObj: PollOption = {
        id: opt.id,
        poll_id: opt.poll_id,
        title: opt.title,
        position: opt.position,
        votes_count: optVotes.length,
      };

      // Si admin : on ajoute la liste détaillée des votants sans doublon
      if (isAdmin) {
        const seenVoterKeys = new Set<string>();
        const optVoters: VoterDetail[] = [];
        for (const v of optVotes) {
          const vKey = getCanonicalVoterKey(v.voter_name) || v.voter_token;
          if (!seenVoterKeys.has(vKey)) {
            seenVoterKeys.add(vKey);
            optVoters.push({
              name: getCanonicalDisplayName(v.voter_name),
              voted_at: v.created_at,
            });
          }
        }
        optObj.voters = optVoters;
      }

      return optObj;
    });

    return {
      id: p.id,
      question: p.question,
      description: p.description,
      image_url: p.image_url || null,
      allow_multiple: p.allow_multiple,
      is_closed: p.is_closed,
      created_at: p.created_at,
      created_by: p.created_by,
      options: formattedOptions,
      total_votes: deduplicatedPollVotes.length,
      total_voters: totalVoters,
      user_voted_options: userVotedOptionIds,
      user_voter_name: currentUserName,
    };
  });
}

/**
 * Récupère tous les sondages en cours (non clôturés) pour affichage direct côté serveur (SSR) sur l'accueil.
 * Évite tout clignotement ou retard d'affichage au premier rendu.
 */
export async function getActivePollsForHome(): Promise<Poll[]> {
  const polls = await getAllPolls(false);
  return polls.filter((p) => !p.is_closed);
}

export async function getActivePollForHome(): Promise<Poll | null> {
  const active = await getActivePollsForHome();
  return active[0] || null;
}

/**
 * Créer un nouveau sondage et envoie une notification push à tous les utilisateurs.
 */
export async function createPoll({
  question,
  description,
  image_url,
  allow_multiple,
  options,
  created_by,
}: {
  question: string;
  description?: string;
  image_url?: string;
  allow_multiple: boolean;
  options: string[];
  created_by?: string;
}): Promise<Poll> {
  const pollId = crypto.randomUUID();
  const now = new Date().toISOString();

  const newPoll = {
    id: pollId,
    question: question.trim(),
    description: description ? description.trim() : null,
    image_url: image_url ? await storeImage(image_url.trim()) : null,
    allow_multiple: !!allow_multiple,
    is_closed: false,
    created_at: now,
    created_by: created_by || null,
  };

  const newOptions = options
    .map((title, idx) => ({
      id: crypto.randomUUID(),
      poll_id: pollId,
      title: title.trim(),
      position: idx,
    }))
    .filter((o) => o.title.length > 0);

  if (newOptions.length < 1) {
    throw new Error("Un sondage doit comporter au moins 1 option.");
  }

  // 1. Sauvegarde Supabase
  let savedToSupabase = false;
  try {
    const db = getDbClient();
    if (db) {
      const { error: pollErr } = await db.from("polls").insert(newPoll);
      if (pollErr && (pollErr.code === "42703" || pollErr.message?.includes("image_url"))) {
        // Fallback si la colonne image_url n'a pas encore été créée dans Supabase
        const { image_url: _ignored, ...pollWithoutImg } = newPoll;
        const { error: retryErr } = await db.from("polls").insert(pollWithoutImg);
        if (!retryErr) {
          const { error: optErr } = await db.from("poll_options").insert(newOptions);
          if (!optErr) {
            savedToSupabase = true;
          }
        }
      } else if (!pollErr) {
        const { error: optErr } = await db.from("poll_options").insert(newOptions);
        if (!optErr) {
          savedToSupabase = true;
        }
      }
    }
  } catch {
    // Failover local
  }

  // 2. Toujours sauvegarder également en local
  const store = readLocalStore();
  store.polls.unshift(newPoll);
  store.options.push(...newOptions);
  writeLocalStore(store);

  // 3. Envoi de la notification push à tous les adhérents abonnés
  try {
    await sendPushToAll({
      title: "📊 Nouveau sondage SPS",
      body: newPoll.question,
      url: "/sondages",
    });
  } catch (err) {
    console.error("[createPoll] Erreur notification push :", err);
  }

  return {
    ...newPoll,
    options: newOptions.map((o) => ({ ...o, votes_count: 0, voters: [] })),
    total_votes: 0,
    total_voters: 0,
    user_voted_options: [],
  };
}

type VoteRules = { is_closed: boolean; allow_multiple: boolean };

function assertVoteAllowed(
  poll: VoteRules,
  optionIds: string[],
  validOptionIds: string[],
  sameNameVotes: { voter_token: string }[],
  voterToken: string,
  isAdmin: boolean
) {
  if (poll.is_closed) {
    throw new Error("Ce sondage est clôturé, les votes ne sont plus acceptés.");
  }
  if (!poll.allow_multiple && optionIds.length > 1) {
    throw new Error("Ce sondage n'autorise qu'un seul choix.");
  }
  if (optionIds.some((id) => !validOptionIds.includes(id))) {
    throw new Error("Option de vote invalide.");
  }
  if (!isAdmin && sameNameVotes.some((v) => v.voter_token !== voterToken)) {
    throw new Error(
      "Un vote existe déjà à ce nom, depuis un autre appareil. Pour le modifier, utilise cet appareil ou demande à un admin."
    );
  }
}

async function getVoteRules(db: NonNullable<ReturnType<typeof getDbClient>>, poll_id: string): Promise<VoteRules> {
  const { data, error } = await db
    .from("polls")
    .select("is_closed, allow_multiple")
    .eq("id", poll_id)
    .maybeSingle();
  if (error) throw new Error("Impossible de vérifier le sondage, réessaie dans un instant.");
  if (!data) throw new Error("Sondage introuvable.");
  return data as VoteRules;
}

/**
 * Enregistre ou met à jour le vote d'un membre (prénom + nom, sans compte).
 * Seul le jeton du navigateur qui a voté (ou un admin) peut modifier un vote existant.
 */
export async function submitPollVote({
  poll_id,
  voter_name,
  voter_token,
  selected_option_ids,
  isAdmin = false,
}: {
  poll_id: string;
  voter_name: string;
  voter_token: string;
  selected_option_ids: string[];
  isAdmin?: boolean;
}): Promise<{ ok: boolean; message: string }> {
  const cleanName = voter_name.trim().replace(/\s+/g, " ");
  if (!cleanName || cleanName.split(" ").length < 2) {
    throw new Error("Merci d'indiquer ton prénom ET ton nom.");
  }

  if (!voter_token) {
    throw new Error("Jeton de vote manquant.");
  }

  const canonicalKey = getCanonicalVoterKey(cleanName);
  const sameName = (v: { voter_name: string }) => getCanonicalVoterKey(v.voter_name) === canonicalKey;
  const optionIds = [...new Set(selected_option_ids)];
  const now = new Date().toISOString();
  const rows = optionIds.map((option_id) => ({
    poll_id,
    option_id,
    voter_name: getCanonicalDisplayName(cleanName),
    voter_token,
    created_at: now,
  }));
  const ok = { ok: true, message: "Vote enregistré avec succès !" };

  const db = getDbClient();
  if (db) {
    const failed = "Ton vote n'a pas pu être enregistré, réessaie dans un instant.";
    const [poll, options, votes] = await Promise.all([
      getVoteRules(db, poll_id),
      db.from("poll_options").select("id").eq("poll_id", poll_id),
      db.from("poll_votes").select("id, voter_name, voter_token").eq("poll_id", poll_id),
    ]);
    if (options.error || votes.error) throw new Error(failed);
    const existing = (votes.data || []) as { id: string; voter_name: string; voter_token: string }[];
    assertVoteAllowed(
      poll,
      optionIds,
      (options.data || []).map((o) => o.id),
      existing.filter(sameName),
      voter_token,
      isAdmin
    );

    // On écrit avant d'effacer : si l'écriture échoue, l'ancien vote reste en place.
    let keptIds: string[] = [];
    if (rows.length > 0) {
      const { data, error } = await db
        .from("poll_votes")
        .upsert(rows, { onConflict: "poll_id,voter_token,option_id" })
        .select("id");
      if (error) throw new Error(failed);
      keptIds = (data || []).map((v) => v.id);
    }
    const staleIds = existing
      .filter((v) => (v.voter_token === voter_token || sameName(v)) && !keptIds.includes(v.id))
      .map((v) => v.id);
    if (staleIds.length > 0) {
      const { error } = await db.from("poll_votes").delete().in("id", staleIds);
      if (error) throw new Error(failed);
    }
    return ok;
  }

  // Sans Supabase (dev local, tests) : fichier JSON.
  const store = readLocalStore();
  const poll = store.polls.find((p) => p.id === poll_id);
  if (!poll) throw new Error("Sondage introuvable.");
  assertVoteAllowed(
    poll,
    optionIds,
    store.options.filter((o) => o.poll_id === poll_id).map((o) => o.id),
    store.votes.filter((v) => v.poll_id === poll_id && sameName(v)),
    voter_token,
    isAdmin
  );
  store.votes = store.votes.filter(
    (v) => !(v.poll_id === poll_id && (v.voter_token === voter_token || sameName(v)))
  );
  store.votes.push(...rows.map((r) => ({ id: crypto.randomUUID(), ...r })));
  writeLocalStore(store);
  return ok;
}

/**
 * Supprime le vote du navigateur qui porte ce jeton, et lui seul.
 */
export async function deletePollVote({
  poll_id,
  voter_token,
}: {
  poll_id: string;
  voter_token: string;
}): Promise<{ ok: boolean; message: string }> {
  if (!voter_token) {
    throw new Error("Jeton de vote manquant.");
  }
  const closed = "Ce sondage est clôturé, votre vote ne peut plus être supprimé.";
  const ok = { ok: true, message: "Votre vote a bien été supprimé." };

  const db = getDbClient();
  if (db) {
    if ((await getVoteRules(db, poll_id)).is_closed) throw new Error(closed);
    const { error } = await db
      .from("poll_votes")
      .delete()
      .eq("poll_id", poll_id)
      .eq("voter_token", voter_token);
    if (error) throw new Error("Ton vote n'a pas pu être supprimé, réessaie dans un instant.");
    return ok;
  }

  const store = readLocalStore();
  if (store.polls.find((p) => p.id === poll_id)?.is_closed) throw new Error(closed);
  store.votes = store.votes.filter((v) => !(v.poll_id === poll_id && v.voter_token === voter_token));
  writeLocalStore(store);
  return ok;
}

/**
 * Clôturer ou rouvrir un sondage (réservé admin).
 */
export async function togglePollStatus(poll_id: string, is_closed: boolean): Promise<boolean> {
  let supabaseUpdated = false;
  try {
    const db = getDbClient();
    if (db) {
      const { data, error } = await db
        .from("polls")
        .update({ is_closed })
        .eq("id", poll_id)
        .select("id");
      if (!error && data && data.length > 0) {
        supabaseUpdated = true;
      }
    }
  } catch (err) {
    console.error("[togglePollStatus] Erreur Supabase :", err);
  }

  const store = readLocalStore();
  let localUpdated = false;
  const poll = store.polls.find((p) => p.id === poll_id);
  if (poll) {
    poll.is_closed = is_closed;
    writeLocalStore(store);
    localUpdated = true;
  }
  return supabaseUpdated || localUpdated;
}

export interface UpdatePollInput {
  poll_id: string;
  question: string;
  description?: string | null;
  image_url?: string | null;
  allow_multiple: boolean;
  options: { id?: string; title: string }[];
}

/**
 * Met à jour un sondage existant (réservé admin).
 * Préserve les options existantes et leurs votes correspondants.
 */
export async function updatePoll({
  poll_id,
  question,
  description,
  image_url,
  allow_multiple,
  options,
}: UpdatePollInput): Promise<boolean> {
  const cleanQuestion = question.trim();
  if (!cleanQuestion) {
    throw new Error("La question ne peut pas être vide.");
  }

  const cleanOptions = options
    .map((o, idx) => ({
      id: o.id?.trim() || undefined,
      title: o.title.trim(),
      position: idx,
    }))
    .filter((o) => o.title.length > 0);

  if (cleanOptions.length < 1) {
    throw new Error("Un sondage doit comporter au moins 1 option.");
  }

  image_url = await storeImage(image_url);

  let supabaseUpdated = false;

  // 1. Supabase
  try {
    const db = getDbClient();
    if (db) {
      const updateData: Record<string, any> = {
        question: cleanQuestion,
        description: description?.trim() || null,
        allow_multiple: Boolean(allow_multiple),
      };
      if (image_url !== undefined) {
        updateData.image_url = image_url?.trim() || null;
      }

      const { data: updatedPolls, error: pollErr } = await db
        .from("polls")
        .update(updateData)
        .eq("id", poll_id)
        .select("id");

      if (pollErr && (pollErr.code === "42703" || pollErr.message?.includes("image_url"))) {
        delete updateData.image_url;
        const { data: retryPolls, error: retryErr } = await db
          .from("polls")
          .update(updateData)
          .eq("id", poll_id)
          .select("id");
        if (!retryErr && retryPolls && retryPolls.length > 0) {
          supabaseUpdated = true;
        }
      } else if (!pollErr && updatedPolls && updatedPolls.length > 0) {
        supabaseUpdated = true;
      }

      const { data: currentOptions } = await db
        .from("poll_options")
        .select("id")
        .eq("poll_id", poll_id);

      const currentOptionIds = new Set((currentOptions || []).map((o) => o.id));
      const keptOptionIds = new Set(cleanOptions.map((o) => o.id).filter(Boolean));

      // Supprimer les options retirées
      const toDeleteIds = [...currentOptionIds].filter((id) => !keptOptionIds.has(id));
      if (toDeleteIds.length > 0) {
        await db.from("poll_options").delete().in("id", toDeleteIds);
      }

      // Mettre à jour les options conservées et insérer les nouvelles
      for (const opt of cleanOptions) {
        if (opt.id && currentOptionIds.has(opt.id)) {
          await db
            .from("poll_options")
            .update({ title: opt.title, position: opt.position })
            .eq("id", opt.id);
        } else {
          const newOptId = opt.id || crypto.randomUUID();
          opt.id = newOptId;
          await db.from("poll_options").insert({
            id: newOptId,
            poll_id,
            title: opt.title,
            position: opt.position,
          });
        }
      }
    }
  } catch (err) {
    console.error("[updatePoll] Erreur Supabase :", err);
  }

  // 2. Synchroniser le fichier local (store)
  const store = readLocalStore();
  let localUpdated = false;
  const poll = store.polls.find((p) => p.id === poll_id);

  if (poll) {
    localUpdated = true;
    poll.question = cleanQuestion;
    poll.description = description?.trim() || null;
    if (image_url !== undefined) {
      poll.image_url = image_url?.trim() || null;
    }
    poll.allow_multiple = Boolean(allow_multiple);

    // Mettre à jour les options locales
    const existingLocalOptionIds = new Set(
      store.options.filter((o) => o.poll_id === poll_id).map((o) => o.id)
    );
    const newOptionIds = new Set(cleanOptions.map((o) => o.id).filter(Boolean));
    const removedOptionIds = new Set(
      [...existingLocalOptionIds].filter((id) => !newOptionIds.has(id))
    );

    // Supprimer les options et votes retirés
    store.options = store.options.filter(
      (o) => !(o.poll_id === poll_id && removedOptionIds.has(o.id))
    );
    store.votes = store.votes.filter(
      (v) => !(v.poll_id === poll_id && removedOptionIds.has(v.option_id))
    );

    // Mettre à jour ou ajouter les options
    for (const opt of cleanOptions) {
      const existing = store.options.find((o) => o.id === opt.id);
      if (existing) {
        existing.title = opt.title;
        existing.position = opt.position;
      } else {
        const optId = opt.id || crypto.randomUUID();
        opt.id = optId;
        store.options.push({
          id: optId,
          poll_id,
          title: opt.title,
          position: opt.position,
        });
      }
    }

    writeLocalStore(store);
  }

  return supabaseUpdated || localUpdated;
}

/**
 * Supprimer un sondage (réservé admin).
 */
export async function deletePoll(poll_id: string): Promise<boolean> {
  let supabaseDeleted = false;
  try {
    const db = getDbClient();
    if (db) {
      const { data, error } = await db
        .from("polls")
        .delete()
        .eq("id", poll_id)
        .select("id");
      if (!error && data && data.length > 0) {
        supabaseDeleted = true;
      }
    }
  } catch (err) {
    console.error("[deletePoll] Erreur Supabase :", err);
  }

  const store = readLocalStore();
  const hadPoll = store.polls.some((p) => p.id === poll_id);
  store.polls = store.polls.filter((p) => p.id !== poll_id);
  store.options = store.options.filter((o) => o.poll_id !== poll_id);
  store.votes = store.votes.filter((v) => v.poll_id !== poll_id);
  if (hadPoll) {
    writeLocalStore(store);
  }
  return supabaseDeleted || hadPoll;
}
