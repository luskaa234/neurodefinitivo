"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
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

  useEffect(() => {
    let cancelled = false;

    const loadStoredUser = async () => {
      try {
        const storedUser = localStorage.getItem(STORAGE_KEY);
        if (!storedUser) return;

        const parsedUser = JSON.parse(storedUser) as Partial<User>;
        if (!parsedUser?.id) {
          localStorage.removeItem(STORAGE_KEY);
          return;
        }

        const { data: freshUser, error } = await supabase
          .from("users")
          .select("*")
          .eq("id", parsedUser.id)
          .single();

        if (cancelled) return;

        if (error || !freshUser) {
          localStorage.removeItem(STORAGE_KEY);
          setUser(null);
          return;
        }

        if (freshUser.is_active === false) {
          localStorage.removeItem(STORAGE_KEY);
          setUser(null);
          toast.error("Usuário inativo. Entre com uma conta ativa.");
          return;
        }

        const userSession: User = { ...freshUser };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(userSession));
        setUser(userSession);
      } catch (error) {
        console.error("Erro ao carregar usuário:", error);
        localStorage.removeItem(STORAGE_KEY);
        setUser(null);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    loadStoredUser();

    return () => {
      cancelled = true;
    };
  }, []);

  const login = async (email: string, password: string): Promise<boolean> => {
    try {
      setIsLoading(true);

      const normalizedEmail = email.trim().toLowerCase();
      const { data: userData, error } = await supabase
        .from("users")
        .select("*")
        .eq("email", normalizedEmail)
        .single();

      if (error || !userData) {
        toast.error("E-mail não encontrado");
        return false;
      }

      if (userData.is_active === false) {
        toast.error("Usuário inativo");
        return false;
      }

      if (!userData.password || userData.password !== password) {
        toast.error("Senha incorreta");
        return false;
      }

      const userSession: User = { ...userData };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(userSession));
      setUser(userSession);

      toast.success(`Bem-vindo, ${userData.name}!`);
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

  const loginAsUser = async (userId: string): Promise<boolean> => {
    try {
      setIsLoading(true);

      const { data: userData, error } = await supabase
        .from("users")
        .select("*")
        .eq("id", userId)
        .single();

      if (error || !userData) {
        toast.error("Usuário não encontrado");
        return false;
      }

      if (userData.is_active === false) {
        toast.error("Usuário inativo");
        return false;
      }

      const userSession: User = { ...userData };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(userSession));
      setUser(userSession);

      toast.success(`Logado como ${userData.name}`);
      router.push("/");

      return true;
    } catch (error) {
      console.error("Erro ao logar como usuário:", error);
      toast.error("Erro ao tentar logar como usuário");
      return false;
    } finally {
      setIsLoading(false);
    }
  };

  const logout = async () => {
    localStorage.removeItem(STORAGE_KEY);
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
