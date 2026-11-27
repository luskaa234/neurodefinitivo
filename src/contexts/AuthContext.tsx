"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { authJson } from "@/lib/authFetch";
import { toast } from "sonner";
import { useRouter } from "next/navigation";

interface User {
  id: string;
  name: string;
  email: string;
  role: "admin" | "financeiro" | "agendamento" | "medico" | "paciente";
  avatar_url?: string;
  created_at: string;
  is_active: boolean;
  phone?: string;
  cpf?: string;
  birth_date?: string;
  address?: string;
  crm?: string;
  specialty?: string;
  password?: string;
}

interface AuthContextType {
  user: User | null;
  login: (email: string, password: string) => Promise<boolean>;
  loginAsUser: (userId: string) => Promise<boolean>;
  logout: () => Promise<void>;
  isLoading: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);
const STORAGE_KEY = "neuro-integrar-user";

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const router = useRouter();

  // Carrega a ficha (public.users) de quem está logado no Supabase Auth.
  const loadProfile = async (authUserId: string): Promise<User | null> => {
    const { data, error } = await supabase
      .from("users")
      .select("*")
      .eq("id", authUserId)
      .maybeSingle();
    if (error || !data) return null;
    const { password: _ignored, ...profile } = data as User;
    void _ignored;
    return profile as User;
  };

  useEffect(() => {
    let cancelled = false;

    // Sessão antiga (antes do login seguro) não vale mais.
    try {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem("neuro-integrar-credentials");
    } catch {
      // ignore
    }

    const restore = async () => {
      try {
        const { data } = await supabase.auth.getSession();
        const sessionUser = data.session?.user;
        if (!sessionUser) {
          if (!cancelled) setUser(null);
          return;
        }
        const profile = await loadProfile(sessionUser.id);
        if (cancelled) return;
        if (!profile || profile.is_active === false) {
          await supabase.auth.signOut();
          setUser(null);
          if (profile?.is_active === false) toast.error("Usuário inativo. Entre com uma conta ativa.");
          return;
        }
        setUser(profile);
      } catch (error) {
        console.error("Erro ao carregar usuário:", error);
        if (!cancelled) setUser(null);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    restore();

    const { data: listener } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT" && !cancelled) setUser(null);
    });

    return () => {
      cancelled = true;
      listener.subscription.unsubscribe();
    };
  }, []);

  const login = async (email: string, password: string): Promise<boolean> => {
    try {
      setIsLoading(true);

      const normalizedEmail = email.trim().toLowerCase();
      const { data, error } = await supabase.auth.signInWithPassword({
        email: normalizedEmail,
        password,
      });

      if (error || !data.user) {
        toast.error("E-mail ou senha incorretos");
        return false;
      }

      const profile = await loadProfile(data.user.id);
      if (!profile) {
        await supabase.auth.signOut();
        toast.error("Usuário não encontrado");
        return false;
      }

      if (profile.is_active === false) {
        await supabase.auth.signOut();
        toast.error("Usuário inativo");
        return false;
      }

      setUser(profile);
      toast.success(`Bem-vindo, ${profile.name}!`);
      router.push("/");
      return true;
    } catch (error) {
      console.error("Erro no login:", error);
      toast.error("Erro interno ao tentar fazer login");
      return false;
    } finally {
      setIsLoading(false);
    }
  };

  // "Entrar como" outro usuário: só administrador, conferido no servidor.
  const loginAsUser = async (userId: string): Promise<boolean> => {
    try {
      setIsLoading(true);

      const { token_hash } = await authJson<{ token_hash: string }>("/api/auth/impersonate", {
        method: "POST",
        body: JSON.stringify({ userId }),
      });

      const { data, error } = await supabase.auth.verifyOtp({ token_hash, type: "magiclink" });
      if (error || !data.user) {
        toast.error("Não foi possível entrar como este usuário");
        return false;
      }

      const profile = await loadProfile(data.user.id);
      if (!profile) {
        await supabase.auth.signOut();
        toast.error("Usuário não encontrado");
        return false;
      }

      setUser(profile);
      toast.success(`Logado como ${profile.name}`);
      router.push("/");
      return true;
    } catch (error: any) {
      console.error("Erro ao logar como usuário:", error);
      toast.error(error?.message || "Erro ao tentar logar como usuário");
      return false;
    } finally {
      setIsLoading(false);
    }
  };

  const logout = async () => {
    await supabase.auth.signOut();
    setUser(null);
    toast.success("Logout realizado com sucesso!");
    router.push("/");
  };

  return (
    <AuthContext.Provider value={{ user, login, loginAsUser, logout, isLoading }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
