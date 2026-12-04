import webpush from "web-push";
import { createAdminClient } from "./supabase/admin";
import { isSameVoter } from "./voterCanonical";

function configureWebPush() {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) {
    throw new Error("Cles VAPID manquantes (NEXT_PUBLIC_VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY).");
  }
  // Doit etre une URL mailto: ou https: (specification VAPID) — on reutilise
  // l'URL du site, deja en variable d'env, plutot que d'en ajouter une
  // dediee juste pour ca.
  const subject = process.env.NEXT_PUBLIC_SITE_URL || "https://spsapp2.vercel.app";
  webpush.setVapidDetails(subject, publicKey, privateKey);
}

export interface PushPayload {
  title: string;
  body: string;
  // Chemin ouvert au clic sur la notification (ex: "/rides/<id>").
  url?: string;
  // Métadonnées de ciblage (ex: "ride_reminder" + rideId)
  type?: string;
  rideId?: string;
}

async function sendPushToSubscribers(
  subs: Array<{ id: string; endpoint: string; p256dh: string; auth: string }>,
  payload: PushPayload
): Promise<void> {
  if (!subs || subs.length === 0) return;

  const admin = createAdminClient();
  const json = JSON.stringify(payload);

  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, json);
      } catch (err: unknown) {
        const statusCode = (err as { statusCode?: number })?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          // Abonnement perime (desinstalle, permission revoquee...) : on le
          // retire pour ne pas re-essayer indefiniment dans le vide.
          await admin.from("push_subscriptions").delete().eq("id", sub.id);
        } else {
          console.error("[push] echec d'envoi a un abonne :", (err as Error)?.message || err);
        }
      }
    })
  );
}

/**
 * Envoie une notification push a tous les abonnes enregistres (nouvelle
 * sortie, sortie modifiee, ou message libre depuis l'admin). Best-effort et
 * silencieux par design.
 */
export async function sendPushToAll(payload: PushPayload): Promise<void> {
  try {
    configureWebPush();
  } catch (err) {
    console.error("[push] configuration manquante :", err);
    return;
  }

  const admin = createAdminClient();
  const { data: subs, error } = await admin.from("push_subscriptions").select("id, endpoint, p256dh, auth");
  if (error) {
    console.error("[push] impossible de lire les abonnements :", error.message);
    return;
  }

  await sendPushToSubscribers(subs || [], payload);
}

/**
 * Envoie une notification push UNIQUEMENT aux appareils des administrateurs
 * (ex: alerte lorsqu'une nouvelle idee est postee dans la boîte à idées).
 */
export async function sendPushToAdmins(
  payload: PushPayload
): Promise<{ success: boolean; count: number; error?: string }> {
  try {
    configureWebPush();
  } catch (err) {
    const msg = (err as Error)?.message || String(err);
    console.error("[push] configuration manquante :", msg);
    return { success: false, count: 0, error: msg };
  }

  const admin = createAdminClient();
  const { data: subs, error } = await admin
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth")
    .eq("is_admin", true);

  if (error) {
    console.error("[push] impossible de lire les abonnements admin :", error.message);
    return { success: false, count: 0, error: error.message };
  }

  const list = subs || [];
  console.log(`[push] Envoi notification aux admins : ${list.length} appareil(s) admin ciblé(s)`);
  if (list.length === 0) {
    console.warn("[push] Aucun appareil abonné avec is_admin=true. Aucune notification push délivrée.");
    return { success: true, count: 0 };
  }

  await sendPushToSubscribers(list, payload);
  return { success: true, count: list.length };
}

/**
 * Envoie une notification push ciblée UNIQUEMENT aux participants inscrits
 * sur une sortie (selon leur nom, avec réconciliation canonique).
 * Si un abonné n'a pas encore de nom associé, il reçoit la notification
 * et son service worker filtre localement via registered_rides.
 */
export async function sendPushToParticipants(
  participantNames: string[],
  payload: PushPayload
): Promise<{ success: boolean; count: number }> {
  try {
    configureWebPush();
  } catch (err) {
    console.error("[push] configuration manquante :", err);
    return { success: false, count: 0 };
  }

  if (!participantNames || participantNames.length === 0) {
    return { success: true, count: 0 };
  }

  const admin = createAdminClient();
  const { data: subs, error } = await admin
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth, participant_name");

  if (error) {
    // Si la colonne participant_name n'existe pas encore (fallback)
    const fallbackRes = await admin.from("push_subscriptions").select("id, endpoint, p256dh, auth");
    if (!fallbackRes.error && fallbackRes.data) {
      await sendPushToSubscribers(fallbackRes.data, payload);
      return { success: true, count: fallbackRes.data.length };
    }
    console.error("[push] impossible de lire les abonnements :", error.message);
    return { success: false, count: 0 };
  }

  const list = (subs || []) as Array<{ id: string; endpoint: string; p256dh: string; auth: string; participant_name?: string | null }>;

  // Filtrer les abonnés :
  // - Si le nom du participant est renseigné, on vérifie la correspondance avec l'un des inscrits (isSameVoter)
  // - Si pas de nom renseigné (ancien abonné avant migration), on l'inclut pour que son SW filtre via IndexedDB
  const targetedSubs = list.filter((sub) => {
    if (!sub.participant_name) return true; // repli vers le filtrage SW local
    return participantNames.some((name) => isSameVoter(sub.participant_name!, name));
  });

  if (targetedSubs.length === 0) {
    return { success: true, count: 0 };
  }

  await sendPushToSubscribers(targetedSubs, payload);
  return { success: true, count: targetedSubs.length };
}

/**
 * Envoie une notification push strictement ciblée aux appareils dont le
 * `participant_name` est renseigné et correspond à l'un des noms fournis
 * (via réconciliation canonique isSameVoter).
 * Contrairement à `sendPushToParticipants`, les abonnements anonymes (sans nom)
 * ne sont jamais ciblés.
 */
export async function sendPushToNamedMembers(
  memberNames: string[],
  payload: PushPayload
): Promise<{ success: boolean; count: number }> {
  try {
    configureWebPush();
  } catch (err) {
    console.error("[push] configuration manquante :", err);
    return { success: false, count: 0 };
  }

  const cleanNames = (memberNames || []).map((n) => n.trim()).filter(Boolean);
  if (cleanNames.length === 0) {
    return { success: true, count: 0 };
  }

  const admin = createAdminClient();
  const { data: subs, error } = await admin
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth, participant_name")
    .not("participant_name", "is", null);

  if (error) {
    console.error("[push] impossible de lire les abonnements nominatifs :", error.message);
    return { success: false, count: 0 };
  }

  const list = (subs || []) as Array<{
    id: string;
    endpoint: string;
    p256dh: string;
    auth: string;
    participant_name?: string | null;
  }>;

  const targetedSubs = list.filter(
    (sub) =>
      Boolean(sub.participant_name) &&
      cleanNames.some((name) => isSameVoter(sub.participant_name!, name))
  );

  if (targetedSubs.length === 0) {
    return { success: true, count: 0 };
  }

  await sendPushToSubscribers(targetedSubs, payload);
  return { success: true, count: targetedSubs.length };
}
