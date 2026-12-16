import { NextResponse } from "next/server";
import { submitPollVote, deletePollVote } from "@/lib/pollsStorage";
import { logActivity } from "@/lib/activityLogger";
import { checkIsAdminServer } from "@/lib/adminGuard";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: { id: string } }
) {
  try {
    const pollId = params.id;
    const body = await request.json().catch(() => ({}));

    const voterName = String(body.voter_name || "").trim();
    const voterToken = String(body.voter_token || "").trim();
    const selectedOptionIds = Array.isArray(body.selected_option_ids)
      ? (body.selected_option_ids as string[])
      : [];

    if (!pollId) {
      return NextResponse.json({ error: "Sondage manquant." }, { status: 400 });
    }

    if (!voterName) {
      return NextResponse.json({ error: "Merci d'indiquer ton prénom et ton nom." }, { status: 400 });
    }

    if (!voterToken) {
      return NextResponse.json({ error: "Jeton de vote manquant." }, { status: 400 });
    }

    const result = await submitPollVote({
      poll_id: pollId,
      voter_name: voterName,
      voter_token: voterToken,
      selected_option_ids: selectedOptionIds,
      isAdmin: await checkIsAdminServer(),
    });

    // Journal d'activité SPS
    await logActivity({
      actorType: "member",
      actorName: voterName,
      clientToken: voterToken,
      action: "poll_vote",
      targetType: "poll",
      targetId: pollId,
      details: {
        selected_option_ids: selectedOptionIds,
      },
      request,
    });

    return NextResponse.json(result);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: { id: string } }
) {
  try {
    const pollId = params.id;
    const { searchParams } = new URL(request.url);
    const body = await request.json().catch(() => ({}));

    const voterName = String(body.voter_name || searchParams.get("voter_name") || "").trim();
    const voterToken = String(body.voter_token || searchParams.get("voter_token") || "").trim();

    if (!pollId) {
      return NextResponse.json({ error: "Sondage manquant." }, { status: 400 });
    }

    if (!voterToken) {
      return NextResponse.json(
        { error: "Jeton de vote manquant." },
        { status: 400 }
      );
    }

    const result = await deletePollVote({
      poll_id: pollId,
      voter_token: voterToken,
    });

    // Journal d'activité SPS
    await logActivity({
      actorType: "member",
      actorName: voterName || "Membre",
      clientToken: voterToken || null,
      action: "poll_unvote",
      targetType: "poll",
      targetId: pollId,
      request,
    });

    return NextResponse.json(result);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
