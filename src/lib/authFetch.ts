import { supabase } from "@/lib/supabase";

/** fetch para as rotas /api do sistema, enviando o login de quem está usando. */
export async function authFetch(input: string, init: RequestInit = {}) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  const headers = new Headers(init.headers || {});
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return fetch(input, { ...init, headers });
}

/** Chama uma rota /api e devolve o JSON; lança erro com a mensagem do servidor. */
export async function authJson<T = any>(input: string, init: RequestInit = {}): Promise<T> {
  const res = await authFetch(input, init);
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    throw new Error(body?.error || `Erro ${res.status}`);
  }
  return body as T;
}
