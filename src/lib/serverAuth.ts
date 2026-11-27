import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";

export type AppRole = "admin" | "financeiro" | "agendamento" | "medico" | "paciente";

export const STAFF_ROLES: AppRole[] = ["admin", "financeiro", "agendamento", "medico"];

export type Requester = {
  id: string;
  email: string | null;
  role: AppRole;
  name: string | null;
};

type Result = { requester: Requester; error?: undefined } | { requester?: undefined; error: NextResponse };

const deny = (status: number, message: string) =>
  NextResponse.json({ error: message }, { status });

/**
 * Confere no servidor quem está fazendo o pedido: lê o token de login
 * enviado no cabeçalho Authorization, valida no Supabase e carrega o
 * usuário ativo. Opcionalmente exige um dos perfis informados.
 */
export async function requireRequester(req: Request, roles?: AppRole[]): Promise<Result> {
  const header = req.headers.get("authorization") || "";
  const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  if (!token) return { error: deny(401, "Faça login para continuar.") };

  const admin = getSupabaseAdmin();
  const { data: authData, error: authError } = await admin.auth.getUser(token);
  if (authError || !authData?.user) return { error: deny(401, "Sessão expirada. Entre novamente.") };

  const { data: profile, error: profileError } = await admin
    .from("users")
    .select("id, email, role, name, is_active")
    .eq("id", authData.user.id)
    .maybeSingle();

  if (profileError || !profile) return { error: deny(403, "Usuário não encontrado.") };
  if (profile.is_active === false) return { error: deny(403, "Usuário inativo.") };
  if (roles && !roles.includes(profile.role)) return { error: deny(403, "Acesso negado.") };

  return {
    requester: {
      id: profile.id,
      email: profile.email ?? null,
      role: profile.role,
      name: profile.name ?? null,
    },
  };
}
