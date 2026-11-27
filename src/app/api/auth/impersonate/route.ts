import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { requireRequester } from "@/lib/serverAuth";

/**
 * "Entrar como" (só administrador): gera um código de uso único para
 * entrar na conta de outro usuário, sem precisar da senha dele.
 */
export async function POST(req: Request) {
  const auth = await requireRequester(req, ["admin"]);
  if (auth.error) return auth.error;

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Dados inválidos." }, { status: 400 });
  }
  const userId = String(body?.userId || "");
  if (!userId) return NextResponse.json({ error: "Usuário não informado." }, { status: 400 });

  const admin = getSupabaseAdmin();
  const { data: target } = await admin.from("users").select("id, is_active").eq("id", userId).maybeSingle();
  if (!target) return NextResponse.json({ error: "Usuário não encontrado." }, { status: 404 });
  if (target.is_active === false) return NextResponse.json({ error: "Usuário inativo." }, { status: 400 });

  const { data: loginUser } = await admin.auth.admin.getUserById(userId);
  if (!loginUser?.user?.email) {
    return NextResponse.json({ error: "Este usuário ainda não tem senha de acesso. Defina uma senha antes." }, { status: 400 });
  }

  const { data, error } = await admin.auth.admin.generateLink({
    type: "magiclink",
    email: loginUser.user.email,
  });
  const tokenHash = data?.properties?.hashed_token;
  if (error || !tokenHash) {
    return NextResponse.json({ error: error?.message || "Não foi possível gerar o acesso." }, { status: 400 });
  }

  return NextResponse.json({ token_hash: tokenHash });
}
