import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { requireRequester, type AppRole } from "@/lib/serverAuth";

const ROLES: AppRole[] = ["admin", "financeiro", "agendamento", "medico", "paciente"];
const PROFILE_FIELDS = ["phone", "cpf", "birth_date", "address", "crm", "specialty", "avatar_url"] as const;

/**
 * Cria um usuário com login: cria o acesso no Supabase Auth (senha
 * embaralhada) e a ficha em public.users com o mesmo id.
 * Admin cria qualquer perfil; agendamento cria todos menos admin.
 */
export async function POST(req: Request) {
  const auth = await requireRequester(req, ["admin", "agendamento"]);
  if (auth.error) return auth.error;
  const { requester } = auth;

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Dados inválidos." }, { status: 400 });
  }

  const name = String(body?.name || "").trim();
  const email = String(body?.email || "").trim().toLowerCase();
  const password = String(body?.password || "");
  const role = String(body?.role || "") as AppRole;

  if (!name || !email || !ROLES.includes(role)) {
    return NextResponse.json({ error: "Informe nome, e-mail e perfil." }, { status: 400 });
  }
  if (password.length < 6) {
    return NextResponse.json({ error: "A senha precisa ter pelo menos 6 caracteres." }, { status: 400 });
  }
  if (role === "admin" && requester.role !== "admin") {
    return NextResponse.json({ error: "Só um administrador pode criar administradores." }, { status: 403 });
  }

  const admin = getSupabaseAdmin();

  const { data: existing } = await admin.from("users").select("id").ilike("email", email).maybeSingle();
  if (existing) {
    return NextResponse.json({ error: "Este e-mail já está em uso." }, { status: 409 });
  }

  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { name },
  });
  if (createError || !created?.user) {
    return NextResponse.json({ error: createError?.message || "Não foi possível criar o login." }, { status: 400 });
  }

  const row: Record<string, unknown> = {
    id: created.user.id,
    name,
    email,
    role,
    is_active: body?.is_active ?? true,
  };
  for (const field of PROFILE_FIELDS) {
    if (body?.[field] !== undefined && body?.[field] !== "") row[field] = body[field];
  }

  const { data: user, error: insertError } = await admin.from("users").insert([row]).select().single();
  if (insertError || !user) {
    await admin.auth.admin.deleteUser(created.user.id);
    return NextResponse.json({ error: insertError?.message || "Não foi possível salvar o usuário." }, { status: 400 });
  }

  return NextResponse.json({ user });
}
