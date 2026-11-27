import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { requireRequester, type Requester } from "@/lib/serverAuth";

type Params = { params: Promise<{ id: string }> };

async function loadTarget(id: string) {
  const admin = getSupabaseAdmin();
  const { data } = await admin.from("users").select("id, email, role, name").eq("id", id).maybeSingle();
  return data as { id: string; email: string | null; role: string; name: string | null } | null;
}

function canManage(requester: Requester, target: { role: string }) {
  if (requester.role === "admin") return true;
  return requester.role === "agendamento" && target.role !== "admin";
}

/**
 * Altera o login de um usuário: nova senha e/ou novo e-mail.
 * Se o usuário ainda não tem login (ex.: paciente cadastrado sem senha),
 * o login é criado com o mesmo id.
 */
export async function PATCH(req: Request, { params }: Params) {
  const auth = await requireRequester(req, ["admin", "agendamento"]);
  if (auth.error) return auth.error;
  const { id } = await params;

  const target = await loadTarget(id);
  if (!target) return NextResponse.json({ error: "Usuário não encontrado." }, { status: 404 });
  if (!canManage(auth.requester, target)) {
    return NextResponse.json({ error: "Só um administrador pode alterar este usuário." }, { status: 403 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Dados inválidos." }, { status: 400 });
  }

  const password = body?.password ? String(body.password) : "";
  const email = body?.email ? String(body.email).trim().toLowerCase() : "";
  if (password && password.length < 6) {
    return NextResponse.json({ error: "A senha precisa ter pelo menos 6 caracteres." }, { status: 400 });
  }
  if (!password && !email) return NextResponse.json({ ok: true });

  const admin = getSupabaseAdmin();
  const { data: current } = await admin.auth.admin.getUserById(id);

  if (current?.user) {
    const changes: Record<string, unknown> = {};
    if (password) changes.password = password;
    if (email && email !== (current.user.email || "").toLowerCase()) {
      changes.email = email;
      changes.email_confirm = true;
    }
    if (Object.keys(changes).length) {
      const { error } = await admin.auth.admin.updateUserById(id, changes);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    }
  } else if (password) {
    const loginEmail = email || (target.email || "").trim().toLowerCase();
    if (!loginEmail) {
      return NextResponse.json({ error: "Cadastre um e-mail antes de definir a senha." }, { status: 400 });
    }
    const { error } = await admin.auth.admin.createUser({
      id,
      email: loginEmail,
      password,
      email_confirm: true,
      user_metadata: { name: target.name },
    } as any);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  }

  return NextResponse.json({ ok: true });
}

/** Remove o login do usuário (a ficha em public.users é apagada pela tela). */
export async function DELETE(req: Request, { params }: Params) {
  const auth = await requireRequester(req, ["admin", "agendamento"]);
  if (auth.error) return auth.error;
  const { id } = await params;

  if (id === auth.requester.id) {
    return NextResponse.json({ error: "Você não pode excluir o seu próprio usuário." }, { status: 400 });
  }

  const target = await loadTarget(id);
  if (target && !canManage(auth.requester, target)) {
    return NextResponse.json({ error: "Só um administrador pode excluir este usuário." }, { status: 403 });
  }

  const admin = getSupabaseAdmin();
  const { data: current } = await admin.auth.admin.getUserById(id);
  if (current?.user) {
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  }

  return NextResponse.json({ ok: true });
}
