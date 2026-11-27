"use client";

import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
} from "react";
import { supabase } from "@/lib/supabase";
import { authJson } from "@/lib/authFetch";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { sendPushNotification } from "@/lib/push";
import { createWhatsAppMessage, type WhatsAppMessageType } from "@/lib/whatsapp";
import { createInternalNotification } from "@/lib/notifications";
import {
  getAppointmentPersonLabel,
  getAppointmentRecipientName,
  getAppointmentServiceLabel,
  isResponsibleMeeting,
} from "@/utils/appointments";
import {
  cleanAppointmentNotes,
  hasInternalRecurrenceNote,
  parseAppointmentNotes,
  RECURRENCE_OVERRIDE_NOTE_PREFIX,
} from "@/utils/appointmentNotes";

/* ======================================================
   TIPOS (ALINHADOS AO BANCO REAL)
====================================================== */

export type UserRole =
  | "admin"
  | "financeiro"
  | "agendamento"
  | "medico"
  | "paciente";

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  created_at: string;
  is_active: boolean;
  phone?: string;
  responsavel?: string;
  valor_mensal?: number | null;
}

/* 🔥 STATUS REAL DO BANCO */
export type AppointmentStatus =
  | "agendado"
  | "pendente"
  | "confirmado"
  | "realizado"
  | "cancelado";

export interface Appointment {
  id: string;

  patient_id: string; // principal
  doctor_id: string; // principal

  // ✅ DERIVADOS (NÃO EXISTEM COMO COLUNAS)
  patient_ids: string[];
  doctor_ids: string[];

  date: string; // YYYY-MM-DD
  time: string; // HH:mm (ou HH:mm:ss no banco)
  status: AppointmentStatus;
  type: string;
  notes?: string | null;
  price: number;
  created_at: string;
  is_fixed?: boolean;
  is_virtual?: boolean;
  is_professional_meeting?: boolean;
  recurrence_source_id?: string;
  recurrence_date?: string;
  is_recurring_instance?: boolean;
  is_recurring_override?: boolean;
}

export interface AppointmentRecurrence {
  id: string;
  appointment_id: string;
  frequency: "weekly" | "monthly";
  interval: number;
  end_date?: string | null;
  created_at: string;
}

export interface FinancialRecord {
  id: string;
  type: "receita" | "despesa";
  amount: number;
  description: string;
  category: string;
  date: string;
  appointment_id?: string | null;
  status: "pendente" | "pago" | "cancelado";
  created_at: string;
}

export interface MedicalRecord {
  id: string;
  patient_id: string;
  doctor_id: string;
  appointment_id: string;
  date: string;
  description: string;
  notes?: string | null;
  created_at: string;
}

/* ⚠️ NÃO EXISTE TABELA services NO SEU BANCO
   → Mantido como MOCK para NÃO QUEBRAR telas (services.find) */
export interface Service {
  id: string;
  name: string;
  duration: number;
  price: number;
  description: string;
  category: string;
  is_active: boolean;
  created_at: string;
}

/* ======================================================
   CONTEXTO
====================================================== */

interface AppContextType {
  users: User[];
  doctors: User[];
  patients: User[];
  appointments: Appointment[];
  recurrences: AppointmentRecurrence[];
  financialRecords: FinancialRecord[];
  medicalRecords: MedicalRecord[];
  services: Service[];

  loading: boolean;
  error: string | null;

  reloadAll: () => Promise<void>;

  addUser: (
    data: Omit<User, "id" | "created_at"> & { password?: string },
    password?: string
  ) => Promise<boolean>;
  updateUser: (
    id: string,
    data: Partial<User> & { password?: string }
  ) => Promise<boolean>;
  deleteUser: (id: string) => Promise<boolean>;

  // ⚠️ Aqui aceitamos patient_ids/doctor_ids opcionais para multi seleção
  addAppointment: (
    data: Omit<Appointment, "id" | "created_at"> & {
      patient_ids?: string[];
      doctor_ids?: string[];
    }
  ) => Promise<boolean>;

  updateAppointment: (
    id: string,
    data: Partial<Appointment> & {
      patient_ids?: string[];
      doctor_ids?: string[];
    }
  ) => Promise<boolean>;

  deleteAppointment: (id: string) => Promise<boolean>;

  addFinancialRecord: (
    data: Omit<FinancialRecord, "id" | "created_at">
  ) => Promise<boolean>;
  updateFinancialRecord: (
    id: string,
    data: Partial<FinancialRecord>
  ) => Promise<boolean>;
  deleteFinancialRecord: (id: string) => Promise<boolean>;

  addService: (
    data: Omit<Service, "id" | "created_at">
  ) => Promise<boolean>;
  updateService: (id: string, data: Partial<Service>) => Promise<boolean>;
  deleteService: (id: string) => Promise<boolean>;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

const CACHE_KEY = "neuro-app-cache-v1";
const CACHE_METADATA_VERSION = 2;
const CACHE_DB_NAME = "neuro-integrar-cache";
const CACHE_DB_STORE = "app-cache";
const CACHE_DB_VERSION = 1;
const CACHE_DB_SNAPSHOT_KEY = "loadAll";

type AppDataCache = {
  users: User[];
  appointments: Appointment[];
  financialRecords: FinancialRecord[];
  medicalRecords: MedicalRecord[];
  recurrences: AppointmentRecurrence[];
  savedAt: string;
  version: number;
};

const safeLocalStorageGet = (key: string) => {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

const safeLocalStorageSet = (key: string, value: string) => {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
};

const safeLocalStorageRemove = (key: string) => {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
};

const safeJsonParse = <T,>(raw: string | null, fallback: T): T => {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

const openAppCacheDb = async () => {
  if (typeof window === "undefined" || !("indexedDB" in window)) return null;

  return new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = window.indexedDB.open(CACHE_DB_NAME, CACHE_DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(CACHE_DB_STORE)) {
          db.createObjectStore(CACHE_DB_STORE, { keyPath: "key" });
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
};

const readAppDataCache = async () => {
  const db = await openAppCacheDb();
  if (!db) return null;

  return new Promise<AppDataCache | null>((resolve) => {
    try {
      const tx = db.transaction(CACHE_DB_STORE, "readonly");
      const store = tx.objectStore(CACHE_DB_STORE);
      const request = store.get(CACHE_DB_SNAPSHOT_KEY);

      request.onsuccess = () => {
        const payload = request.result?.payload;
        resolve(payload && typeof payload === "object" ? (payload as AppDataCache) : null);
      };
      request.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
      tx.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
};

const writeAppDataCache = async (payload: AppDataCache) => {
  const db = await openAppCacheDb();
  if (!db) return false;

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      try {
        db.close();
      } catch {
        // non-fatal
      }
      resolve(ok);
    };

    try {
      const tx = db.transaction(CACHE_DB_STORE, "readwrite");
      const store = tx.objectStore(CACHE_DB_STORE);
      store.put({ key: CACHE_DB_SNAPSHOT_KEY, payload });
      tx.oncomplete = () => finish(true);
      tx.onerror = () => finish(false);
      tx.onabort = () => finish(false);
    } catch {
      finish(false);
    }
  });
};

const writeCacheMetadata = (savedAt: string) => {
  safeLocalStorageRemove(CACHE_KEY);
  safeLocalStorageSet(
    CACHE_KEY,
    JSON.stringify({
      version: CACHE_METADATA_VERSION,
      storage: "indexeddb",
      savedAt,
    })
  );
};

// Dono dos dados guardados no aparelho. Se outra pessoa entrar, o cache é apagado.
const CACHE_OWNER_KEY = "neuro-app-cache-owner";

const clearAppDataCache = async () => {
  safeLocalStorageRemove(CACHE_KEY);
  safeLocalStorageRemove(CACHE_OWNER_KEY);
  const db = await openAppCacheDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CACHE_DB_STORE, "readwrite");
      tx.objectStore(CACHE_DB_STORE).delete(CACHE_DB_SNAPSHOT_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
};

const cacheAppData = async (payload: Omit<AppDataCache, "version">) => {
  const cachePayload: AppDataCache = {
    ...payload,
    version: CACHE_METADATA_VERSION,
  };

  const saved = await writeAppDataCache(cachePayload);
  if (saved) {
    writeCacheMetadata(cachePayload.savedAt);
  } else {
    safeLocalStorageRemove(CACHE_KEY);
  }

  return saved;
};

const patchAppointmentInOfflineCache = async (
  appointmentId: string,
  patch: Partial<Appointment>
) => {
  try {
    const cached = await readAppDataCache();
    const cachedAppointments = Array.isArray(cached?.appointments)
      ? cached.appointments
      : [];
    if (!cached || !cachedAppointments.length) return;

    const allowedPatch: Record<string, any> = {};
    [
      "patient_id",
      "doctor_id",
      "date",
      "time",
      "status",
      "type",
      "notes",
      "price",
      "is_fixed",
      "is_professional_meeting",
    ].forEach((key) => {
      if ((patch as any)[key] !== undefined) {
        allowedPatch[key] = (patch as any)[key];
      }
    });
    if (Object.keys(allowedPatch).length === 0) return;

    const savedAt = new Date().toISOString();
    await cacheAppData({
      ...cached,
      appointments: cachedAppointments.map((apt) =>
        apt?.id === appointmentId ? { ...apt, ...allowedPatch } : apt
      ),
      savedAt,
    });
  } catch {
    // non-fatal
  }
};

/* ======================================================
   PROVIDER
====================================================== */

export function AppProvider({ children }: { children: React.ReactNode }) {
  const isInternalRecurrenceNote = (notes?: string | null) => {
    return hasInternalRecurrenceNote(notes);
  };
  const buildRecurrenceInstanceNote = (
    _sourceId: string,
    _date: string,
    notes?: string | null
  ) => cleanAppointmentNotes(notes) || null;
  const pendingStatusRef = React.useRef<"agendado" | "pendente">("agendado");
  const { user: authUser, isLoading: authLoading } = useAuth();
  const authUserId = authUser?.id ?? null;
  const [users, setUsers] = useState<User[]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [recurrences, setRecurrences] = useState<AppointmentRecurrence[]>([]);
  const [financialRecords, setFinancialRecords] = useState<FinancialRecord[]>(
    []
  );
  const [medicalRecords, setMedicalRecords] = useState<MedicalRecord[]>([]);

  // 🔥 SEMPRE array (nunca undefined) para não quebrar services.find
  const [services, setServices] = useState<Service[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const SERVICES_KEY = "neuro-services-v1";
  const PENDING_STATUS_START_DATE = "2026-07-10";
  const usersRef = React.useRef<User[]>([]);
  const appointmentsRef = React.useRef<Appointment[]>([]);
  const optimisticPendingRef = React.useRef<Map<string, number>>(new Map());
  const financialRecoveryRef = React.useRef(false);
  const isLoadingAllRef = React.useRef(false);
  const pendingLoadAllRef = React.useRef(false);
  const isLoadingAppointmentsOnlyRef = React.useRef(false);
  const pendingAppointmentsOnlyRef = React.useRef(false);
  const realtimeLoadTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  useEffect(() => {
    usersRef.current = users;
  }, [users]);

  useEffect(() => {
    appointmentsRef.current = appointments;
  }, [appointments]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const parsed = safeJsonParse<any[]>(safeLocalStorageGet(SERVICES_KEY), []);
      const list: Service[] = (Array.isArray(parsed) ? parsed : []).map((s: any) => ({
        id: String(s.id || crypto.randomUUID()),
        name: String(s.name || "Serviço"),
        duration: Number(s.duration) || 60,
        price: Number(s.price) || 0,
        description: s.description ? String(s.description) : "",
        category: s.category ? String(s.category) : "Outros",
        is_active: s.is_active !== false,
        created_at: s.created_at ? String(s.created_at) : new Date().toISOString(),
      }));

      // Serviço padrão para agendamento com médicos: avaliação em reunião com os pais.
      const hasReuniaoPais = list.some(
        (s) => s.name.trim().toLowerCase() === "avaliação (reunião com os pais)"
      );
      const withDefaults = hasReuniaoPais
        ? list
        : [
            {
              id: crypto.randomUUID(),
              name: "Avaliação (Reunião com os pais)",
              duration: 60,
              price: 0,
              description: "Avaliação em reunião com os pais/responsáveis do paciente.",
              category: "Avaliação",
              is_active: true,
              created_at: new Date().toISOString(),
            },
            ...list,
          ];

      setServices(withDefaults);
      if (!hasReuniaoPais) {
        safeLocalStorageSet(SERVICES_KEY, JSON.stringify(withDefaults));
      }
    } catch {
      // non-fatal
    }
  }, []);

  const doctors = users.filter((u) => u.role === "medico");
  const patients = users.filter((u) => u.role === "paciente");

  const uniq = (arr: string[] = []) =>
    Array.from(new Set(arr.filter(Boolean)));

  const normalizeTimeToHHMM = (t?: string | null) => {
    if (!t) return "";
    const raw = String(t).trim();
    const m = raw.match(/(\d{1,2}):(\d{2})/);
    if (!m) return "";
    return `${m[1].padStart(2, "0")}:${m[2]}`;
  };

  const normalizePhone = (value?: string | null) => {
    if (!value) return "";
    const digits = value.replace(/\D/g, "");
    if (!digits) return "";
    if (digits.startsWith("55")) {
      return digits.length >= 12 ? digits : "";
    }
    if (digits.length === 10 || digits.length === 11) {
      return `55${digits}`;
    }
    return "";
  };

  const getUserById = (id?: string | null) =>
    id ? users.find((u) => u.id === id) : undefined;

  const toPositiveMoney = (value: unknown) => {
    if (typeof value === "number") {
      return Number.isFinite(value) && value > 0 ? value : 0;
    }

    const raw = String(value ?? "").trim();
    if (!raw) return 0;

    const normalized = raw
      .replace(/[^\d,.-]/g, "")
      .replace(/\.(?=\d{3}(?:\D|$))/g, "")
      .replace(",", ".");
    const parsed = Number(normalized);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  };

  const getPatientAppointmentPrice = (
    patientId?: string | null,
    fallback = 0
  ) => {
    const patient = getUserById(patientId);
    const patientPrice = toPositiveMoney(patient?.valor_mensal);
    if (patientPrice > 0) return patientPrice;
    return toPositiveMoney(fallback);
  };

  const resolvePatientAppointmentPrice = async (
    patientId?: string | null,
    fallback = 0
  ) => {
    const localPrice = getPatientAppointmentPrice(patientId, fallback);
    if (localPrice > 0 || !patientId) return localPrice;

    const { data: patientRow, error } = await supabase
      .from("patients")
      .select("valor_mensal")
      .eq("user_id", patientId)
      .maybeSingle();

    if (error) {
      console.warn(
        "resolvePatientAppointmentPrice non-fatal:",
        error?.message || error
      );
      return toPositiveMoney(fallback);
    }

    const dbPrice = toPositiveMoney((patientRow as any)?.valor_mensal);
    return dbPrice > 0 ? dbPrice : toPositiveMoney(fallback);
  };

  const getUsersByIds = (ids: string[] = []) =>
    ids.map((id) => getUserById(id)).filter(Boolean) as User[];

  const toUiStatus = (s: AppointmentStatus) =>
    s === "pendente" || s === "agendado" ? "agendado" : s;

  const isAppointmentStatusConstraintError = (err: any) => {
    const msg = String(err?.message || err || "").toLowerCase();
    return msg.includes("appointments_status_check");
  };

  const alternatePendingStatus = (status: "agendado" | "pendente") =>
    status === "agendado" ? "pendente" : "agendado";

  const normalizeAppointmentStatusForDb = (
    status?: AppointmentStatus | string | null
  ): AppointmentStatus => {
    if (!status) {
      return pendingStatusRef.current;
    }
    if (
      status === "pendente" ||
      status === "agendado" ||
      status === "confirmado" ||
      status === "realizado" ||
      status === "cancelado"
    ) {
      return status;
    }
    return pendingStatusRef.current;
  };

  const buildStatusCandidates = (
    status?: AppointmentStatus | string | null
  ): AppointmentStatus[] => {
    const normalized = normalizeAppointmentStatusForDb(status);
    if (normalized === "agendado" || normalized === "pendente") {
      const alt = alternatePendingStatus(normalized);
      return [normalized, alt];
    }
    return [normalized];
  };

  const forceAppointmentsFromStartDateToPending = async () => {
    const candidates = buildStatusCandidates("pendente");
    let lastError: any = null;

    for (const candidate of candidates) {
      const { error } = await supabase
        .from("appointments")
        .update({ status: candidate })
        .gte("date", PENDING_STATUS_START_DATE)
        .neq("status", candidate);

      if (!error) {
        if (candidate === "agendado" || candidate === "pendente") {
          pendingStatusRef.current = candidate;
        }
        return candidate;
      }

      lastError = error;
      if (!isAppointmentStatusConstraintError(error)) break;
    }

    throw lastError || new Error("Não foi possível deixar os agendamentos pendentes.");
  };

  const removeDuplicateAppointments = async () => {
    const pageSize = 1000;
    let from = 0;
    const allRows: any[] = [];

    while (true) {
      const { data, error } = await supabase
        .from("appointments")
        .select("id,date,time,doctor_id,patient_id,created_at,notes")
        .order("created_at", { ascending: true })
        .range(from, from + pageSize - 1);

      if (error) throw error;

      const batch = data ?? [];
      allRows.push(...batch);
      if (batch.length < pageSize) break;
      from += pageSize;
    }

    const rows = allRows.filter((apt: any) => {
      return !hasInternalRecurrenceNote(apt?.notes);
    });

    const groups = new Map<string, any[]>();
    rows.forEach((apt: any) => {
      const key = `${apt.date}|${normalizeTimeToHHMM(apt.time)}|${apt.doctor_id}|${apt.patient_id}`;
      const list = groups.get(key) || [];
      list.push(apt);
      groups.set(key, list);
    });

    const toDelete: string[] = [];
    groups.forEach((list) => {
      if (list.length <= 1) return;
      const sorted = list
        .slice()
        .sort(
          (a, b) =>
            new Date(a.created_at || 0).getTime() -
            new Date(b.created_at || 0).getTime()
        );
      // mantém o mais antigo, remove os demais
      toDelete.push(...sorted.slice(1).map((row) => row.id).filter(Boolean));
    });

    if (!toDelete.length) return 0;

    const chunkSize = 20;
    for (let i = 0; i < toDelete.length; i += chunkSize) {
      const ids = toDelete.slice(i, i + chunkSize);
      const { error: apError } = await supabase
        .from("appointment_patients")
        .delete()
        .in("appointment_id", ids);
      if (apError) throw apError;

      const { error: adError } = await supabase
        .from("appointment_doctors")
        .delete()
        .in("appointment_id", ids);
      if (adError) throw adError;

      const { error: frError } = await supabase
        .from("financial_records")
        .delete()
        .in("appointment_id", ids);
      if (frError) throw frError;

      const { error: aError } = await supabase
        .from("appointments")
        .delete()
        .in("id", ids);
      if (aError) throw aError;
    }

    return toDelete.length;
  };

  const formatDateTime = (date?: string, time?: string) => {
    if (!date || !time) return "";
    const [y, m, d] = date.split("-");
    const t = normalizeTimeToHHMM(time);
    return `${d}/${m}/${y} ${t}`;
  };

  const formatDateOnly = (date?: string) => {
    if (!date) return "";
    const [y, m, d] = date.split("-");
    return `${d}/${m}/${y}`;
  };

  const getDoctorName = (doctorId?: string | null) =>
    doctorId ? getUserById(doctorId)?.name || "Médico" : "Médico";

  const getAppointmentFinancialStatus = (
    status?: AppointmentStatus | string | null
  ): FinancialRecord["status"] => {
    if (status === "cancelado") return "cancelado";
    return "pendente";
  };

  const shouldHaveAppointmentFinancialRecord = (
    status?: AppointmentStatus | string | null
  ) => status === "confirmado" || status === "realizado";

  const buildAppointmentFinancialPayload = async (
    appointment: Partial<Appointment> & { id: string }
  ): Promise<Omit<FinancialRecord, "id" | "created_at">> => {
    const patient = getUserById(appointment.patient_id);
    const patientName = patient?.name || "Paciente";
    const { data: patientRow } = appointment.patient_id
      ? await supabase
          .from("patients")
          .select("responsavel")
          .eq("user_id", appointment.patient_id)
          .maybeSingle()
      : { data: null as any };
    const responsibleName =
      patientRow?.responsavel || patient?.responsavel || "";
    const subjectLabel = appointment.is_professional_meeting
      ? "Reuniao com responsavel"
      : "Consulta";
    const responsibleLabel = responsibleName
      ? ` | Responsavel: ${responsibleName}`
      : "";

    const appointmentAmount =
      toPositiveMoney(appointment.price) ||
      (await resolvePatientAppointmentPrice(appointment.patient_id, 0));

    return {
      type: "receita",
      amount: appointmentAmount,
      description: `${subjectLabel}: ${
        appointment.type || "Atendimento"
      } | Paciente: ${patientName}${responsibleLabel}`,
      category: "Consulta",
      date: appointment.date || new Date().toISOString().slice(0, 10),
      appointment_id: appointment.id,
      status: getAppointmentFinancialStatus(appointment.status),
    };
  };

  const applyFinancialRows = useCallback((rows?: FinancialRecord | FinancialRecord[] | null) => {
    const list = (Array.isArray(rows) ? rows : rows ? [rows] : []).filter(Boolean);
    if (!list.length) return;

    setFinancialRecords((prev) => {
      const changedIds = new Set(list.map((row) => row.id));
      return [...list, ...prev.filter((row) => !changedIds.has(row.id))];
    });
  }, []);

  const syncAppointmentFinancialRecord = async (
    appointment: Partial<Appointment> & { id: string }
  ) => {
    if (!appointment?.id) return;

    const { data: existingRows, error: existingError } = await supabase
      .from("financial_records")
      .select("*")
      .eq("appointment_id", appointment.id)
      .order("created_at", { ascending: true });

    if (existingError) throw existingError;

    const rows = (existingRows || []) as FinancialRecord[];
    const mutableRows = rows.filter((row) => row.status !== "pago");
    const paidRows = rows.filter((row) => row.status === "pago");

    if (appointment.status === "cancelado") {
      if (!mutableRows.length) return;

      const { data: cancelledRows, error } = await supabase
        .from("financial_records")
        .update({ status: "cancelado" })
        .in(
          "id",
          mutableRows.map((row) => row.id)
        )
        .select("*");

      if (error) throw error;
      applyFinancialRows(cancelledRows as FinancialRecord[]);
      return;
    }

    if (!shouldHaveAppointmentFinancialRecord(appointment.status)) {
      if (!mutableRows.length) return;

      const { data: cancelledRows, error } = await supabase
        .from("financial_records")
        .update({ status: "cancelado" })
        .in(
          "id",
          mutableRows.map((row) => row.id)
        )
        .select("*");

      if (error) throw error;
      applyFinancialRows(cancelledRows as FinancialRecord[]);
      return;
    }

    const amount =
      toPositiveMoney(appointment.price) ||
      (await resolvePatientAppointmentPrice(appointment.patient_id, 0));

    if (amount <= 0) {
      if (!mutableRows.length) return;

      const { data: cancelledRows, error } = await supabase
        .from("financial_records")
        .update({ status: "cancelado" })
        .in(
          "id",
          mutableRows.map((row) => row.id)
        )
        .select("*");

      if (error) throw error;
      applyFinancialRows(cancelledRows as FinancialRecord[]);
      return;
    }

    if (toPositiveMoney(appointment.price) <= 0) {
      await supabase
        .from("appointments")
        .update({ price: amount })
        .eq("id", appointment.id);
    }

    const financialPayload = await buildAppointmentFinancialPayload({
      ...appointment,
      price: amount,
      status: "confirmado",
    });

    const patch: Record<string, any> = {
      type: financialPayload.type,
      amount,
      description: financialPayload.description,
      category: financialPayload.category,
      date: financialPayload.date,
      status: "pendente",
      appointment_id: appointment.id,
    };

    if (mutableRows.length) {
      const primaryRow = mutableRows[0];
      const duplicateRows = mutableRows.slice(1);

      const { data: updatedRecord, error } = await supabase
        .from("financial_records")
        .update(patch)
        .eq("id", primaryRow.id)
        .select("*")
        .single();

      if (error) throw error;
      applyFinancialRows(updatedRecord as FinancialRecord);

      if (duplicateRows.length) {
        const { data: cancelledDuplicates, error: dupError } = await supabase
          .from("financial_records")
          .update({ status: "cancelado" })
          .in(
            "id",
            duplicateRows.map((row) => row.id)
          )
          .select("*");

        if (dupError) throw dupError;
        applyFinancialRows(cancelledDuplicates as FinancialRecord[]);
      }
      return;
    }

    if (paidRows.length) return;

    const { data: insertedRecord, error } = await supabase
      .from("financial_records")
      .insert([patch])
      .select("*")
      .single();

    if (error) throw error;
    applyFinancialRows(insertedRecord as FinancialRecord);
  };

  const getPatientDailySummary = (
    patientId: string,
    date: string,
    includeAppointment?: Appointment
  ) => {
    const dayAppointments = appointments.filter(
      (apt) =>
        apt.date === date &&
        (apt.patient_id === patientId ||
          (apt.patient_ids || []).includes(patientId))
    );

    const include =
      includeAppointment &&
      !dayAppointments.some((a) => a.id === includeAppointment.id)
        ? [...dayAppointments, includeAppointment]
        : dayAppointments;

    const sorted = include
      .slice()
      .sort(
        (a, b) =>
          new Date(`${a.date}T${a.time || "00:00"}`).getTime() -
          new Date(`${b.date}T${b.time || "00:00"}`).getTime()
      );

    return sorted.map((apt) => {
      const doctorName = getDoctorName(apt.doctor_id);
      const time = normalizeTimeToHHMM(apt.time);
      const type = apt.type ? ` - ${apt.type}` : "";
      return `${time} (${doctorName}${type})`;
    });
  };

  const openWhatsApp = (to: string, message: string) => {
    const url = `https://api.whatsapp.com/send?phone=${to}&text=${encodeURIComponent(
      message
    )}`;
    window.open(url, "_blank");
  };

  const buildAppointmentMessages = (params: {
    type: "create" | "update" | "cancel" | "reschedule";
    appointment: Appointment;
    previous?: Appointment | null;
    patientIds: string[];
    doctorIds: string[];
  }) => {
    const { type, appointment, previous, patientIds, doctorIds } = params;
    const patientsList = getUsersByIds(patientIds);
    const doctorsList = getUsersByIds(doctorIds);

    const patientNames = patientsList.map((u) => u.name).join(", ");
    const doctorNames = doctorsList.map((u) => u.name).join(", ");

    const dateTime = formatDateTime(appointment.date, appointment.time);
    const prevDateTime = previous
      ? formatDateTime(previous.date, previous.time)
      : "";

    const statusLabel = toUiStatus(appointment.status);

    const dateLabel = formatDateOnly(appointment.date);
    const timeLabel = normalizeTimeToHHMM(appointment.time);
    const serviceLabel = appointment.type ? `com ${appointment.type}` : "com atendimento";

    const patientMessageBase =
      type === "cancel"
        ? `Olá, bom dia, tudo bem?\n${patientNames} seu atendimento agendado para o dia ${dateLabel}, às ${timeLabel}, ${serviceLabel} (${doctorNames}) foi cancelado.`
        : type === "reschedule"
          ? `Olá, bom dia, tudo bem?\n${patientNames} seu atendimento foi reagendado de ${prevDateTime || dateTime} para ${dateLabel}, às ${timeLabel}, ${serviceLabel} (${doctorNames}).`
          : `Olá, bom dia, tudo bem?\n${patientNames} você tem atendimento agendado para o dia ${dateLabel}, às ${timeLabel}, ${serviceLabel} (${doctorNames}).\nPosso confirmar a presença hoje?`;

    const patientSummaries = patientsList.map((p) => ({
      patientId: p.id,
      message: patientMessageBase.replace(patientNames, p.name),
    }));

    const doctorMessage =
      type === "cancel"
        ? `Olá, bom dia, tudo bem?\n${doctorNames} o atendimento agendado para o dia ${dateLabel}, às ${timeLabel}, ${serviceLabel} (${patientNames}) foi cancelado.`
        : type === "reschedule"
          ? `Olá, bom dia, tudo bem?\n${doctorNames} o atendimento foi reagendado de ${prevDateTime || dateTime} para ${dateLabel}, às ${timeLabel}, ${serviceLabel} (${patientNames}).`
          : `Olá, bom dia, tudo bem?\n${doctorNames} você tem atendimento agendado para o dia ${dateLabel}, às ${timeLabel}, ${serviceLabel} (${patientNames}).`;

    return { patientsList, doctorsList, patientSummaries, doctorMessage };
  };

  const buildResponsibleAppointmentMessages = (params: {
    type: "create" | "update" | "cancel" | "reschedule";
    appointment: Appointment;
    previous?: Appointment | null;
    patientIds: string[];
    doctorIds: string[];
  }) => {
    const { type, appointment, previous, patientIds, doctorIds } = params;
    const patientsList = getUsersByIds(patientIds);
    const doctorsList = getUsersByIds(doctorIds);
    const patientNames = patientsList.map((u) => u.name).join(", ");
    const patientDisplayNames = patientsList
      .map((u) => getAppointmentPersonLabel(appointment, u))
      .join(", ");
    const doctorNames = doctorsList.map((u) => u.name).join(", ");
    const dateTime = formatDateTime(appointment.date, appointment.time);
    const prevDateTime = previous
      ? formatDateTime(previous.date, previous.time)
      : "";
    const dateLabel = formatDateOnly(appointment.date);
    const timeLabel = normalizeTimeToHHMM(appointment.time);
    const serviceLabel = getAppointmentServiceLabel(appointment);
    const appointmentWord = isResponsibleMeeting(appointment)
      ? "reuniao"
      : "atendimento";

    const patientMessageBase =
      type === "cancel"
        ? `Ola, bom dia, tudo bem?\n${patientNames} sua ${appointmentWord} agendada para o dia ${dateLabel}, as ${timeLabel}, ${serviceLabel} (${doctorNames}) foi cancelada.`
        : type === "reschedule"
          ? `Ola, bom dia, tudo bem?\n${patientNames} sua ${appointmentWord} foi reagendada de ${prevDateTime || dateTime} para ${dateLabel}, as ${timeLabel}, ${serviceLabel} (${doctorNames}).`
          : `Ola, bom dia, tudo bem?\n${patientNames} voce tem ${appointmentWord} agendada para o dia ${dateLabel}, as ${timeLabel}, ${serviceLabel} (${doctorNames}).\nPosso confirmar a presenca hoje?`;

    const patientSummaries = patientsList.map((p) => ({
      patientId: p.id,
      message: patientMessageBase.replace(
        patientNames,
        getAppointmentRecipientName(appointment, p)
      ),
    }));

    const doctorMessage =
      type === "cancel"
        ? `Ola, bom dia, tudo bem?\n${doctorNames} a ${appointmentWord} agendada para o dia ${dateLabel}, as ${timeLabel}, ${serviceLabel} (${patientDisplayNames}) foi cancelada.`
        : type === "reschedule"
          ? `Ola, bom dia, tudo bem?\n${doctorNames} a ${appointmentWord} foi reagendada de ${prevDateTime || dateTime} para ${dateLabel}, as ${timeLabel}, ${serviceLabel} (${patientDisplayNames}).`
          : `Ola, bom dia, tudo bem?\n${doctorNames} voce tem ${appointmentWord} agendada para o dia ${dateLabel}, as ${timeLabel}, ${serviceLabel} (${patientDisplayNames}).`;

    return { patientsList, doctorsList, patientSummaries, doctorMessage };
  };

  const toWhatsappEventType = (type: "create" | "update" | "cancel" | "reschedule"): WhatsAppMessageType => {
    if (type === "create") return "appointment.created";
    if (type === "cancel") return "appointment.cancelled";
    if (type === "reschedule") return "appointment.rescheduled";
    return "appointment.confirmation";
  };

  const logDoctorNotification = (
    doctorId: string,
    type: "create" | "update" | "cancel" | "reschedule",
    message: string,
    appointmentId: string
  ) => {
    if (typeof window === "undefined") return;
    const doctor = getUserById(doctorId);
    createInternalNotification({
      userId: doctorId,
      title:
        type === "cancel"
          ? "Consulta cancelada"
          : type === "reschedule"
            ? "Consulta remarcada"
            : "Consulta marcada",
      message,
      type: toWhatsappEventType(type),
      entity: "appointments",
      entityId: appointmentId,
    });
    createWhatsAppMessage({
      patientId: doctorId,
      patientName: doctor?.name || "Médico",
      responsibleName: "",
      phone: doctor?.phone || "",
      message,
      messageType: toWhatsappEventType(type),
      status: "sent",
      user: null,
      appointmentId,
    });
  };

  const notifyAppointmentWhatsApp = (params: {
    type: "create" | "update" | "cancel" | "reschedule";
    appointment: Appointment;
    previous?: Appointment | null;
    patientIds: string[];
    doctorIds: string[];
  }) => {
    if (typeof window === "undefined") return;
    if (!navigator.onLine) {
      toast.error("Sem internet para enviar WhatsApp.");
      return;
    }

    if (safeLocalStorageGet("whatsapp-auto") !== "1") {
      return;
    }

    const { type, appointment, patientIds, doctorIds } = params;
    const { patientsList, doctorsList, patientSummaries, doctorMessage } =
      buildResponsibleAppointmentMessages(params);

    const missing: string[] = [];

    patientSummaries.forEach((summary) => {
      const patient = patientsList.find((p) => p.id === summary.patientId);
      const phone = normalizePhone(patient?.phone);
      if (!phone || !patient) {
        missing.push(`Paciente: ${patient?.name || summary.patientId}`);
        return;
      }
      openWhatsApp(phone, summary.message);
      createWhatsAppMessage({
        patientId: patient.id,
        patientName: patient.name,
        responsibleName: "",
        phone,
        message: summary.message,
        messageType: toWhatsappEventType(type),
        status: "sent",
        user: null,
        appointmentId: appointment.id,
      });
      createInternalNotification({
        userId: patient.id,
        title:
          type === "cancel"
            ? "Consulta cancelada"
            : type === "reschedule"
              ? "Consulta remarcada"
              : "Consulta marcada",
        message: summary.message,
        type: toWhatsappEventType(type),
        entity: "appointments",
        entityId: appointment.id,
      });
    });

    doctorsList.forEach((d) => {
      const phone = normalizePhone(d.phone);
      if (!phone) {
        missing.push(`Médico: ${d.name}`);
        return;
      }
      openWhatsApp(phone, doctorMessage);
      logDoctorNotification(d.id, type, doctorMessage, appointment.id);
    });

    if (missing.length) {
      toast.error(`WhatsApp não enviado (sem telefone): ${missing.join(", ")}`);
    } else {
      toast.success("WhatsApp enviado para paciente(s) e médico(s).");
    }
  };

  /* ======================================================
     NORMALIZAÇÃO RELACIONAL
====================================================== */

  const normalizeAppointment = (apt: any): Appointment => {
    const patientRel = apt.appointment_patients ?? [];
    const doctorRel = apt.appointment_doctors ?? [];
    const parsedNotes = parseAppointmentNotes(apt.notes);

    return {
      ...apt,
      time: normalizeTimeToHHMM(apt.time),
      notes: parsedNotes.publicNotes || null,
      patient_ids: uniq([
        apt.patient_id,
        ...patientRel.map((p: any) => p.patient_id),
      ]),
      doctor_ids: uniq([
        apt.doctor_id,
        ...doctorRel.map((d: any) => d.doctor_id),
      ]),
      recurrence_source_id:
        apt.recurrence_source_id || parsedNotes.recurrenceSourceId,
      recurrence_date: apt.recurrence_date || parsedNotes.recurrenceDate,
      is_recurring_instance:
        apt.is_recurring_instance === true || parsedNotes.isRecurringInstance,
      is_recurring_override:
        apt.is_recurring_override === true || parsedNotes.isRecurrenceOverride,
    };
  };

  const RECURRING_END_DATE = "2026-12-31";
  const RECURRENCE_EXPAND_DAYS = 56;

  const pad2 = (n: number) => String(n).padStart(2, "0");

  const toDateOnly = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate());

  const parseDate = (value?: string) => {
    if (!value) return null;
    const [y, m, d] = value.split("-").map(Number);
    if (!y || !m || !d) return null;
    return new Date(y, m - 1, d);
  };

  const formatDate = (d: Date) =>
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

  const addDays = (d: Date, days: number) => {
    const next = new Date(d);
    next.setDate(next.getDate() + days);
    return next;
  };

  const makeAppointmentKey = (apt: Appointment, dateOverride?: string) =>
    `${dateOverride ?? apt.date}|${apt.time}|${apt.doctor_id}|${apt.patient_id}`;

  const expandWeeklyAppointments = (base: Appointment[]) => {
    const isRecurrenceOverride = (apt: Appointment) =>
      apt.is_recurring_override === true || isInternalRecurrenceNote(apt.notes);

    const today = toDateOnly(new Date());
    const fixedEnd = parseDate(RECURRING_END_DATE);
    const maxWindowEnd = addDays(today, RECURRENCE_EXPAND_DAYS);
    const fixedOrDefault = fixedEnd && fixedEnd > today ? fixedEnd : addDays(today, 7);
    const horizon = fixedOrDefault < maxWindowEnd ? fixedOrDefault : maxWindowEnd;
    const existingKeys = new Set(base.map((apt) => makeAppointmentKey(apt)));
    const visibleBase = base.filter((apt) => !isRecurrenceOverride(apt));
    const expanded: Appointment[] = [...visibleBase];

    visibleBase.forEach((apt) => {
      if (apt.status === "cancelado") return;
      if (apt.is_fixed !== true) return;

      const baseDate = parseDate(apt.date);
      if (!baseDate) return;

      let next = baseDate < today ? baseDate : addDays(baseDate, 7);
      while (next < today) next = addDays(next, 7);

      for (; next <= horizon; next = addDays(next, 7)) {
        const nextDate = formatDate(next);
        const key = makeAppointmentKey(apt, nextDate);
        if (existingKeys.has(key)) continue;

        existingKeys.add(key);
        expanded.push({
          ...apt,
          id: `${apt.id}::${nextDate}`,
          date: nextDate,
          // Cada ocorrencia futura exige confirmacao propria: confirmar a
          // ocorrencia de hoje nao pode "adiantar" a da proxima semana.
          status:
            nextDate >= PENDING_STATUS_START_DATE ? "pendente" : apt.status,
          is_virtual: true,
          recurrence_source_id: apt.id,
          recurrence_date: nextDate,
          is_recurring_instance: true,
          is_fixed: true,
        });
      }
    });

    return expanded.sort(
      (a, b) =>
        new Date(`${a.date}T${a.time || "00:00"}`).getTime() -
        new Date(`${b.date}T${b.time || "00:00"}`).getTime()
    );
  };

  const fetchAllAppointments = async () => {
    const pageSize = 1000;
    const allRows: any[] = [];
    let from = 0;

    while (true) {
      let chunkRes = await supabase
        .from("appointments")
        .select(
          `
            *,
            appointment_patients(patient_id),
            appointment_doctors(doctor_id)
          `
        )
        .order("date", { ascending: true })
        .order("time", { ascending: true })
        .range(from, from + pageSize - 1);

      if (chunkRes.error) {
        console.warn(
          "fetchAllAppointments with relations failed, trying fallback:",
          chunkRes.error.message
        );

        const fallbackRes = await supabase
          .from("appointments")
          .select("*")
          .order("date", { ascending: true })
          .order("time", { ascending: true })
          .range(from, from + pageSize - 1);

        if (fallbackRes.error) {
          throw fallbackRes.error;
        }

        const fallbackRows = (fallbackRes.data ?? []).map((a: any) => ({
          ...a,
          appointment_patients: [],
          appointment_doctors: [],
        }));
        allRows.push(...fallbackRows);

        if ((fallbackRows?.length ?? 0) < pageSize) break;
        from += pageSize;
        continue;
      }

      const chunk = chunkRes.data ?? [];
      allRows.push(...chunk);
      if (chunk.length < pageSize) break;
      from += pageSize;
    }

    return allRows;
  };

  /* ======================================================
     LOAD ALL (FONTE ÚNICA)
====================================================== */

  const applyAppointmentsRows = useCallback(
    (allAppointmentsRows: any[]) => {
      const baseAppointments = allAppointmentsRows.map(normalizeAppointment);

      const now = Date.now();
      const serverIds = new Set(baseAppointments.map((apt) => apt.id));
      serverIds.forEach((id) => optimisticPendingRef.current.delete(id));

      const localBase = appointmentsRef.current.filter(
        (apt) => !apt.is_virtual && !String(apt.id || "").includes("::")
      );

      const carryFromOptimistic = localBase.filter((apt) => {
        const createdAt = optimisticPendingRef.current.get(apt.id);
        if (!createdAt) return false;
        const fresh = now - createdAt <= 2 * 60 * 1000;
        if (!fresh) {
          optimisticPendingRef.current.delete(apt.id);
          return false;
        }
        return !serverIds.has(apt.id);
      });

      const mergedBase = [
        ...baseAppointments,
        ...carryFromOptimistic.filter(
          (apt) => !baseAppointments.some((serverApt) => serverApt.id === apt.id)
        ),
      ];

      setAppointments(expandWeeklyAppointments(mergedBase));
    },
    []
  );

  const performLoadAll = useCallback(async () => {
    let coreLoaded = false;
    try {
      setLoading(true);
      setError(null);

      const [usersRes, allAppointmentsRows] = await Promise.all([
        supabase.from("users").select("*"),
        fetchAllAppointments(),
      ]);

      // Falhas críticas: sem usuários ou agendamentos não dá para operar.
      if (usersRes.error) throw usersRes.error;
      if (!Array.isArray(allAppointmentsRows)) {
        throw new Error("Falha ao carregar agendamentos.");
      }

      setUsers(usersRes.data ?? []);
      applyAppointmentsRows(allAppointmentsRows);
      coreLoaded = true;
      setLoading(false);

      const [patientProfilesRes, finRes, medRes, recRes] = await Promise.all([
        supabase.from("patients").select("user_id,responsavel,valor_mensal"),
        supabase.from("financial_records").select("*"),
        supabase.from("medical_records").select("*"),
        supabase.from("appointment_recurrences").select("*"),
      ]);

      const usersWithResponsibles = (usersRes.data ?? []).map((item: any) => {
        const patientProfile = (patientProfilesRes.data ?? []).find(
          (profile: any) => profile.user_id === item.id
        );
        if (!patientProfile) return item;
        return {
          ...item,
          ...(patientProfile.responsavel ? { responsavel: patientProfile.responsavel } : {}),
          ...(patientProfile.valor_mensal != null
            ? { valor_mensal: Number(patientProfile.valor_mensal) }
            : {}),
        };
      });

      if (!patientProfilesRes.error) {
        setUsers(usersWithResponsibles);
      } else {
        console.warn("loadAll patients non-fatal:", patientProfilesRes.error.message);
      }

      if (finRes.error) {
        console.warn("loadAll financial_records non-fatal:", finRes.error.message);
      }
      if (medRes.error) {
        console.warn("loadAll medical_records non-fatal:", medRes.error.message);
      }
      if (recRes.error) {
        console.warn("loadAll appointment_recurrences non-fatal:", recRes.error.message);
      }

      setFinancialRecords(finRes.error ? [] : finRes.data ?? []);
      setMedicalRecords(medRes.error ? [] : medRes.data ?? []);
      setRecurrences(recRes.error ? [] : recRes.data ?? []);

      // garante sempre array
      setServices((prev) => (Array.isArray(prev) ? prev : []));

      try {
        await cacheAppData({
          users: patientProfilesRes.error ? usersRes.data ?? [] : usersWithResponsibles,
          appointments: allAppointmentsRows ?? [],
          financialRecords: finRes.error ? [] : finRes.data ?? [],
          medicalRecords: medRes.error ? [] : medRes.data ?? [],
          recurrences: recRes.error ? [] : recRes.data ?? [],
          savedAt: new Date().toISOString(),
        });
      } catch (cacheErr: any) {
        console.warn("loadAll cache non-fatal:", cacheErr?.message || cacheErr);
      }
    } catch (err: any) {
      console.error("loadAll error:", err?.message || err);
      const hasLiveState =
        usersRef.current.length > 0 || appointmentsRef.current.length > 0;

      if (!hasLiveState) {
        const cached = await readAppDataCache();
        if (cached) {
          setUsers(Array.isArray(cached.users) ? cached.users : []);
          applyAppointmentsRows(
            Array.isArray(cached.appointments) ? cached.appointments : []
          );
          setFinancialRecords(
            Array.isArray(cached.financialRecords) ? cached.financialRecords : []
          );
          setMedicalRecords(
            Array.isArray(cached.medicalRecords) ? cached.medicalRecords : []
          );
          setRecurrences(Array.isArray(cached.recurrences) ? cached.recurrences : []);
          setError("Modo offline: dados carregados do cache");
          return;
        }
      }

      setError(err?.message || "Erro ao carregar dados");
    } finally {
      if (!coreLoaded) setLoading(false);
    }
  }, [applyAppointmentsRows]);

  const loadAll = useCallback(async () => {
    if (isLoadingAllRef.current) {
      pendingLoadAllRef.current = true;
      return;
    }

    isLoadingAllRef.current = true;
    try {
      do {
        pendingLoadAllRef.current = false;
        await performLoadAll();
      } while (pendingLoadAllRef.current);
    } finally {
      isLoadingAllRef.current = false;
    }
  }, [performLoadAll]);

  const patchAppointmentInCache = useCallback(
    (appointmentId: string, patch: Partial<Appointment>) => {
      void patchAppointmentInOfflineCache(appointmentId, patch);
    },
    []
  );

  const refreshInBackground = useCallback(() => {
    void loadAll().catch((err: any) => {
      console.error("background loadAll error:", err?.message || err);
    });
  }, [loadAll]);

  const loadAppointmentsOnly = useCallback(async () => {
    if (isLoadingAppointmentsOnlyRef.current) {
      pendingAppointmentsOnlyRef.current = true;
      return;
    }

    isLoadingAppointmentsOnlyRef.current = true;
    try {
      do {
        pendingAppointmentsOnlyRef.current = false;
        const allAppointmentsRows = await fetchAllAppointments();
        if (Array.isArray(allAppointmentsRows)) {
          applyAppointmentsRows(allAppointmentsRows);
          try {
            const cached = await readAppDataCache();
            if (cached) {
              await cacheAppData({
                ...cached,
                appointments: allAppointmentsRows,
                savedAt: new Date().toISOString(),
              });
            }
          } catch (cacheErr: any) {
            console.warn(
              "loadAppointmentsOnly cache non-fatal:",
              cacheErr?.message || cacheErr
            );
          }
        }
      } while (pendingAppointmentsOnlyRef.current);
    } catch (err: any) {
      console.error("loadAppointmentsOnly error:", err?.message || err);
    } finally {
      isLoadingAppointmentsOnlyRef.current = false;
    }
  }, [applyAppointmentsRows]);

  const refreshAppointmentsInBackground = useCallback(() => {
    void loadAppointmentsOnly();
  }, [loadAppointmentsOnly]);

  const scheduleRealtimeLoadAll = useCallback(() => {
    if (realtimeLoadTimerRef.current) {
      clearTimeout(realtimeLoadTimerRef.current);
    }

    realtimeLoadTimerRef.current = setTimeout(() => {
      realtimeLoadTimerRef.current = null;
      refreshInBackground();
    }, 300);
  }, [refreshInBackground]);

  /* ======================================================
     LOAD INICIAL
====================================================== */

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!authUserId) return;
    if (safeLocalStorageGet(CACHE_OWNER_KEY) !== authUserId) return;
    if (usersRef.current.length > 0 || appointmentsRef.current.length > 0) return;

    let cancelled = false;
    void (async () => {
      try {
        const cached = await readAppDataCache();
        if (cancelled || !cached) return;

        const cachedUsers = Array.isArray(cached.users) ? cached.users : [];
        const cachedAppointments = Array.isArray(cached.appointments)
          ? cached.appointments
          : [];

        if (cachedUsers.length) setUsers(cachedUsers);
        if (cachedAppointments.length) {
          applyAppointmentsRows(cachedAppointments);
        }
        setFinancialRecords(
          Array.isArray(cached.financialRecords) ? cached.financialRecords : []
        );
        setMedicalRecords(
          Array.isArray(cached.medicalRecords) ? cached.medicalRecords : []
        );
        setRecurrences(Array.isArray(cached.recurrences) ? cached.recurrences : []);
      } catch (err: any) {
        console.warn("cache hydrate non-fatal:", err?.message || err);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [applyAppointmentsRows, authUserId]);

  // Carrega os dados só depois do login (o banco não entrega nada sem login)
  // e limpa tudo ao sair ou quando outra pessoa entra no mesmo aparelho.
  useEffect(() => {
    if (authLoading) return;

    if (!authUserId) {
      setUsers([]);
      applyAppointmentsRows([]);
      setFinancialRecords([]);
      setMedicalRecords([]);
      setRecurrences([]);
      void clearAppDataCache();
      return;
    }

    if (safeLocalStorageGet(CACHE_OWNER_KEY) !== authUserId) {
      setUsers([]);
      applyAppointmentsRows([]);
      setFinancialRecords([]);
      setMedicalRecords([]);
      setRecurrences([]);
      void clearAppDataCache().then(() => {
        safeLocalStorageSet(CACHE_OWNER_KEY, authUserId);
        refreshInBackground();
      });
      return;
    }

    refreshInBackground();
  }, [authLoading, authUserId, applyAppointmentsRows, refreshInBackground]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const clearedKey = "justifications-cleared";
    if (safeLocalStorageGet(clearedKey) === "1") return;
    safeLocalStorageRemove("doctor-justifications");
    safeLocalStorageRemove("scheduler-notifications");
    safeLocalStorageSet(clearedKey, "1");
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (loading) return;

    const recoveryKey = "recovery-recurring-overrides-v1";
    if (safeLocalStorageGet(recoveryKey) === "1") return;

    const runRecovery = async () => {
      try {
        const { data: blockedRows, error: blockedErr } = await supabase
          .from("appointments")
          .select("id")
          .like("notes", `${RECURRENCE_OVERRIDE_NOTE_PREFIX}%`);

        if (blockedErr) throw blockedErr;
        const ids = (blockedRows || []).map((r: any) => r.id).filter(Boolean);

        if (!ids.length) {
          safeLocalStorageSet(recoveryKey, "1");
          return;
        }

        // remove possíveis vínculos financeiros gerados por versões anteriores
        const chunkSize = 20;
        for (let i = 0; i < ids.length; i += chunkSize) {
          const batch = ids.slice(i, i + chunkSize);
          const { error: finErr } = await supabase
            .from("financial_records")
            .delete()
            .in("appointment_id", batch);
          if (finErr) throw finErr;

          const { error: aptErr } = await supabase
            .from("appointments")
            .delete()
            .in("id", batch);
          if (aptErr) throw aptErr;
        }

        safeLocalStorageSet(recoveryKey, "1");
        await loadAll();
        toast.success(`Recuperação concluída: ${ids.length} bloqueios removidos.`);
      } catch (err: any) {
        console.error("recovery recurring overrides:", err?.message || err);
        toast.error(err?.message || "Erro ao recuperar agendamentos ocultos.");
      }
    };

    runRecovery();
  }, [loading, loadAll]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (loading) return;

    const dedupeKey = "appointments-dedupe-v3";
    if (safeLocalStorageGet(dedupeKey) === "1") return;

    const run = async () => {
      try {
        const removed = await removeDuplicateAppointments();
        safeLocalStorageSet(dedupeKey, "1");
        if (removed > 0) {
          await loadAll();
          toast.success(`${removed} agendamento(s) duplicado(s) removido(s).`);
        }
      } catch (err: any) {
        console.error("removeDuplicateAppointments:", err?.message || err);
        toast.error(err?.message || "Erro ao remover agendamentos duplicados.");
      }
    };

    run();
  }, [loading, loadAll]);

  useEffect(() => {
    if (loading) return;
    if (financialRecoveryRef.current) return;

    const eligibleAppointments = appointmentsRef.current.filter(
      (apt) =>
        !apt.is_virtual &&
        !String(apt.id || "").includes("::") &&
        shouldHaveAppointmentFinancialRecord(apt.status)
    );

    if (!eligibleAppointments.length) return;
    financialRecoveryRef.current = true;

    const run = async () => {
      for (const appointment of eligibleAppointments) {
        try {
          await syncAppointmentFinancialRecord(appointment);
        } catch (err: any) {
          console.warn(
            "financial recovery non-fatal:",
            appointment.id,
            err?.message || err
          );
        }
      }
      refreshInBackground();
    };

    run();
  }, [loading, refreshInBackground]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (loading) return;

    const migrationKey = "force-pending-from-2026-07-10-v1";
    if (safeLocalStorageGet(migrationKey) === "1") return;
    // Migração de dados: só executa quando habilitada manualmente.
    const enableMigrationKey = "force-pending-from-2026-07-10-enabled";
    if (safeLocalStorageGet(enableMigrationKey) !== "1") {
      safeLocalStorageSet(migrationKey, "1");
      return;
    }

    const run = async () => {
      try {
        await forceAppointmentsFromStartDateToPending();
        safeLocalStorageSet(migrationKey, "1");
        await loadAll();
        toast.success("Agendamentos de 10/07/2026 em diante foram deixados como pendente.");
      } catch (err: any) {
        console.error("forceAppointmentsFromStartDateToPending:", err?.message || err);
        toast.error(err?.message || "Erro ao deixar os agendamentos pendentes.");
      }
    };

    run();
  }, [loading, loadAll]);

  // Mantém a agenda fiel ao banco: sem mutações automáticas de status em background.

  /* ======================================================
     REALTIME
====================================================== */

  useEffect(() => {
    const channel = supabase
      .channel("realtime-appcontext")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "appointments" },
        scheduleRealtimeLoadAll
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "appointment_patients" },
        scheduleRealtimeLoadAll
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "appointment_doctors" },
        scheduleRealtimeLoadAll
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "financial_records" },
        scheduleRealtimeLoadAll
      )
      .subscribe();

    return () => {
      if (realtimeLoadTimerRef.current) {
        clearTimeout(realtimeLoadTimerRef.current);
        realtimeLoadTimerRef.current = null;
      }
      supabase.removeChannel(channel);
    };
  }, [scheduleRealtimeLoadAll]);

  /* ======================================================
     HELPERS RELACIONAIS (MULTI PACIENTE / MULTI MÉDICO)
====================================================== */

  const syncAppointmentPatients = async (
    appointmentId: string,
    patientIds: string[]
  ) => {
    // apaga e recria (simples e confiável)
    const { error: delErr } = await supabase
      .from("appointment_patients")
      .delete()
      .eq("appointment_id", appointmentId);

    if (delErr) throw delErr;

    const unique = uniq(patientIds);
    if (!unique.length) return;

    const rows = unique.map((pid) => ({
      appointment_id: appointmentId,
      patient_id: pid,
    }));

    const { error: insErr } = await supabase
      .from("appointment_patients")
      .insert(rows);

    if (insErr) throw insErr;
  };

  const syncAppointmentDoctors = async (
    appointmentId: string,
    doctorIds: string[]
  ) => {
    const { error: delErr } = await supabase
      .from("appointment_doctors")
      .delete()
      .eq("appointment_id", appointmentId);

    if (delErr) throw delErr;

    const unique = uniq(doctorIds);
    if (!unique.length) return;

    const rows = unique.map((did) => ({
      appointment_id: appointmentId,
      doctor_id: did,
    }));

    const { error: insErr } = await supabase
      .from("appointment_doctors")
      .insert(rows);

    if (insErr) throw insErr;
  };

  const isNonFatalRelationError = (err: any, table: string) => {
    const code = err?.code;
    const msg = String(err?.message || err || "").toLowerCase();
    if (code === "42P01") return true; // relation does not exist
    if (code === "42501") return true; // insufficient_privilege (RLS/permissions)
    if (msg.includes("row level security") || msg.includes("row-level security")) return true;
    if (msg.includes("permission denied")) return true;
    if (msg.includes("relation") && msg.includes(table)) return true;
    return false;
  };

  const trySyncAppointmentPatients = async (
    appointmentId: string,
    patientIds: string[]
  ) => {
    try {
      await syncAppointmentPatients(appointmentId, patientIds);
    } catch (err: any) {
      if (isNonFatalRelationError(err, "appointment_patients")) {
        console.warn("syncAppointmentPatients non-fatal:", err?.message || err);
        return;
      }
      throw err;
    }
  };

  const trySyncAppointmentDoctors = async (
    appointmentId: string,
    doctorIds: string[]
  ) => {
    try {
      await syncAppointmentDoctors(appointmentId, doctorIds);
    } catch (err: any) {
      if (isNonFatalRelationError(err, "appointment_doctors")) {
        console.warn("syncAppointmentDoctors non-fatal:", err?.message || err);
        return;
      }
      throw err;
    }
  };

  /* ======================================================
     CRUD (COM MULTI RELAÇÕES)
====================================================== */

  const addUser: AppContextType["addUser"] = async (data, password) => {
    try {
      const { password: dataPassword, ...rest } = data as any;
      const payload = { ...rest };
      const loginPassword = String(password || dataPassword || "").trim();

      // Com senha: cria o login no servidor (senha guardada de forma segura).
      if (loginPassword) {
        await authJson("/api/users", {
          method: "POST",
          body: JSON.stringify({ ...payload, password: loginPassword }),
        });
        await loadAll();
        return true;
      }

      const { data: created, error } = await supabase
        .from("users")
        .insert([payload])
        .select()
        .single();

      if (error || !created) throw error;

      await loadAll();
      return true;
    } catch (err: any) {
      console.error("addUser:", err?.message || err);
      return false;
    }
  };

  const updateUser: AppContextType["updateUser"] = async (id, data) => {
    try {
      const { password: _password, ...payload } = data as any;
      void _password;

      const { error } = await supabase.from("users").update(payload).eq("id", id);
      if (error) throw error;

      if (payload.status === "pendente" || payload.status === "pago") {
        createInternalNotification({
          userId: null,
          title: payload.status === "pago" ? "Pagamento confirmado" : "Pagamento pendente",
          message: String(payload.description || "Registro financeiro atualizado."),
          type: payload.status === "pago" ? "payment.confirmed" : "payment.pending",
          entity: "financial_records",
        });
      }
      refreshInBackground();
      return true;
    } catch (err: any) {
      console.error("updateUser:", err?.message || err);
      toast.error(err?.message || "Erro ao atualizar usuário");
      return false;
    }
  };

  const deleteUser: AppContextType["deleteUser"] = async (id) => {
    try {
      // Remove primeiro o acesso (login) no servidor.
      await authJson(`/api/users/${id}`, { method: "DELETE" });

      await supabase.from("appointment_patients").delete().eq("patient_id", id);
      await supabase.from("appointment_doctors").delete().eq("doctor_id", id);
      await supabase.from("appointments").delete().eq("patient_id", id);
      await supabase.from("appointments").delete().eq("doctor_id", id);
      await supabase.from("patients").delete().eq("user_id", id);
      await supabase.from("medicos").delete().eq("user_id", id);

      const { error } = await supabase.from("users").delete().eq("id", id);
      if (error) throw error;

      refreshInBackground();
      return true;
    } catch (err: any) {
      console.error("deleteUser:", err?.message || err);
      toast.error(err?.message || "Erro ao excluir usuário");
      return false;
    }
  };

  const addAppointment: AppContextType["addAppointment"] = async (data) => {
    try {
      // ✅ aceita payload do ExcelScheduleGrid (que pode vir com patient_ids/doctor_ids)
      const patientIds = uniq(data.patient_ids ?? [data.patient_id]).filter(
        Boolean
      );
      const doctorIds = uniq(data.doctor_ids ?? [data.doctor_id]).filter(
        Boolean
      );

      const primaryPatientId = data.patient_id || patientIds[0];
      const rawNotes = data.notes ?? null;
      const appointmentPrice = await resolvePatientAppointmentPrice(
        primaryPatientId,
        data.price
      );
      const base = {
        patient_id: primaryPatientId,
        doctor_id: data.doctor_id || doctorIds[0],
        date: data.date,
        time: normalizeTimeToHHMM(data.time),
        status: normalizeAppointmentStatusForDb(data.status),
        type: data.type,
        notes: cleanAppointmentNotes(rawNotes) || null,
        price: appointmentPrice,
        is_fixed: data.is_fixed === true,
        is_professional_meeting: data.is_professional_meeting === true,
      };

      if (!base.patient_id) throw new Error("patient_id obrigatório");
      if (!base.doctor_id) throw new Error("doctor_id obrigatório");

      let apt: any = null;
      let insertError: any = null;
      const statusCandidates = buildStatusCandidates(base.status);
      for (const candidate of statusCandidates) {
        const payload = { ...base, status: candidate };
        const { data: inserted, error } = await supabase
          .from("appointments")
          .insert([payload])
          .select()
          .single();
        if (!error && inserted) {
          apt = inserted;
          if (candidate === "agendado" || candidate === "pendente") {
            pendingStatusRef.current = candidate;
          }
          break;
        }
        insertError = error;
        if (!isAppointmentStatusConstraintError(error)) {
          break;
        }
      }
      if (!apt) throw insertError;

      const isRecurrenceOverride = isInternalRecurrenceNote(rawNotes);

      if (!isRecurrenceOverride) {
        await syncAppointmentFinancialRecord({
          ...base,
          status: apt.status,
          id: apt.id,
          created_at: apt.created_at,
          patient_ids: patientIds,
          doctor_ids: doctorIds,
        });
      }

      // 🔥 salva relações (multi)
      try {
        if (patientIds.length) {
          await trySyncAppointmentPatients(apt.id, patientIds);
        }
        if (doctorIds.length) {
          await trySyncAppointmentDoctors(apt.id, doctorIds);
        }
      } catch (syncErr: any) {
        console.warn(
          "addAppointment relation sync non-fatal:",
          syncErr?.message || syncErr
        );
      }

      // O agendamento já está salvo no banco a partir daqui. As etapas abaixo
      // (cache otimista, WhatsApp, push, log) são best-effort: uma falha nelas
      // não pode fazer o save parecer que deu erro (e travar o painel aberto).
      try {
        // Atualização otimista local para evitar "salvou, mas não aparece"
        // quando houver atraso/erro temporário no reload.
        const optimistic = normalizeAppointment({
          ...apt,
          appointment_patients: patientIds.map((patient_id) => ({ patient_id })),
          appointment_doctors: doctorIds.map((doctor_id) => ({ doctor_id })),
        });
        optimisticPendingRef.current.set(optimistic.id, Date.now());
        setAppointments((prev) => {
          const base = prev.filter(
            (item) => !item.is_virtual && !String(item.id || "").includes("::")
          );
          const nextBase = [...base.filter((item) => item.id !== optimistic.id), optimistic];
          return expandWeeklyAppointments(nextBase);
        });

        refreshAppointmentsInBackground();
        if (!isRecurrenceOverride) {
          const { doctorsList, doctorMessage } = buildResponsibleAppointmentMessages({
            type: "create",
            appointment: apt as Appointment,
            patientIds,
            doctorIds,
          });
          doctorsList.forEach((d) => {
            logDoctorNotification(d.id, "create", doctorMessage, apt.id);
          });
          notifyAppointmentWhatsApp({
            type: "create",
            appointment: apt as Appointment,
            patientIds,
            doctorIds,
          });
          sendPushNotification({ type: "create", appointment: apt as Appointment });
        }
      } catch (sideEffectErr: any) {
        console.warn("addAppointment side-effects non-fatal:", sideEffectErr?.message || sideEffectErr);
      }
      return true;
    } catch (err: any) {
      console.error("addAppointment:", err?.message || err);
      toast.error(err?.message || "Erro ao criar agendamento");
      return false;
    }
  };

  const updateAppointment: AppContextType["updateAppointment"] = async (
    id,
    data
  ) => {
    try {
      const target = appointments.find((a) => a.id === id);
      if (target?.is_virtual || id.includes("::")) {
        const [sourceIdFromVirtual, dateFromVirtual] = String(id).split("::");
        const sourceId = sourceIdFromVirtual || target?.recurrence_source_id || target?.id;
        const source =
          appointments.find((a) => a.id === sourceId) ||
          (target ? { ...target, id: sourceId } : null);

        const sourceDate =
          (data as any)?.date || dateFromVirtual || source?.date || target?.date || "";
        const sourceTime = normalizeTimeToHHMM(source?.time || target?.time || "");
        const sourcePatientId = source?.patient_id || target?.patient_id || "";
        const sourceDoctorId = source?.doctor_id || target?.doctor_id || "";

        if (!sourceId || !sourceDate || !sourceTime || !sourcePatientId || !sourceDoctorId) {
          toast.error("Não foi possível identificar a ocorrência da recorrência.");
          return false;
        }
        // Editar ocorrencia virtual cria uma ocorrencia real naquela data.
        // Assim o status salvo aparece na grade e nao volta para pendente.
        const safeData = ((data as any) || {}) as any;
        const patientIds = uniq(
          safeData.patient_ids ?? source?.patient_ids ?? target?.patient_ids ?? [sourcePatientId]
        );
        const doctorIds = uniq(
          safeData.doctor_ids ?? source?.doctor_ids ?? target?.doctor_ids ?? [sourceDoctorId]
        );
        const primaryPatientId =
          safeData.patient_id && patientIds.includes(safeData.patient_id)
            ? safeData.patient_id
            : patientIds[0] || sourcePatientId;
        const primaryDoctorId =
          safeData.doctor_id && doctorIds.includes(safeData.doctor_id)
            ? safeData.doctor_id
            : doctorIds[0] || sourceDoctorId;

        const instanceFallbackPrice =
          safeData.price !== undefined
            ? Number(safeData.price) || 0
            : Number(target?.price ?? source?.price) || 0;
        const instancePrice = await resolvePatientAppointmentPrice(
          primaryPatientId,
          instanceFallbackPrice
        );
        const instanceBase = {
          patient_id: primaryPatientId,
          doctor_id: primaryDoctorId,
          date: sourceDate,
          time: normalizeTimeToHHMM(safeData.time || target?.time || sourceTime),
          status: normalizeAppointmentStatusForDb(
            safeData.status ?? target?.status ?? source?.status
          ),
          type: safeData.type ?? target?.type ?? source?.type ?? "",
          notes: buildRecurrenceInstanceNote(sourceId, sourceDate, safeData.notes),
          price: instancePrice,
          is_fixed: false,
          is_professional_meeting:
            safeData.is_professional_meeting ??
            target?.is_professional_meeting ??
            source?.is_professional_meeting ??
            false,
        };

        if (!instanceBase.patient_id || !instanceBase.doctor_id) {
          toast.error("Paciente e medico sao obrigatorios para salvar a ocorrencia.");
          return false;
        }

        let inserted: any = null;
        let insertError: any = null;
        for (const candidate of buildStatusCandidates(instanceBase.status)) {
          const { data: row, error } = await supabase
            .from("appointments")
            .insert([{ ...instanceBase, status: candidate }])
            .select()
            .single();

          if (!error && row) {
            inserted = row;
            break;
          }

          insertError = error;
          if (!isAppointmentStatusConstraintError(error)) break;
        }

        if (!inserted) throw insertError;

        await trySyncAppointmentPatients(inserted.id, patientIds);
        await trySyncAppointmentDoctors(inserted.id, doctorIds);

        await syncAppointmentFinancialRecord({
          ...instanceBase,
          id: inserted.id,
          created_at: inserted.created_at,
          patient_ids: patientIds,
          doctor_ids: doctorIds,
          status: inserted.status,
        });

        const optimistic = normalizeAppointment({
          ...inserted,
          recurrence_source_id: sourceId,
          recurrence_date: sourceDate,
          is_recurring_instance: true,
          appointment_patients: patientIds.map((patient_id) => ({ patient_id })),
          appointment_doctors: doctorIds.map((doctor_id) => ({ doctor_id })),
        });

        optimisticPendingRef.current.set(optimistic.id, Date.now());
        setAppointments((prev) => {
          const base = prev.filter(
            (item) => !item.is_virtual && !String(item.id || "").includes("::")
          );
          const nextBase = [
            ...base.filter((item) => item.id !== optimistic.id),
            optimistic,
          ];
          return expandWeeklyAppointments(nextBase);
        });

        refreshAppointmentsInBackground();
        return true;
      }
      const previous = appointments.find((a) => a.id === id) || null;
      const patientIds = data.patient_ids
        ? uniq(data.patient_ids)
        : undefined;
      const doctorIds = data.doctor_ids ? uniq(data.doctor_ids) : undefined;

      // ⚠️ nunca envie patient_ids/doctor_ids para a tabela appointments
      const {
        patient_ids: _pids,
        doctor_ids: _dids,
        ...rest
      } = data as any;

      const patch: any = { ...rest };
      if (patch.notes !== undefined) {
        patch.notes = cleanAppointmentNotes(patch.notes) || null;
      }
      const desiredStatus =
        patch.status !== undefined
          ? normalizeAppointmentStatusForDb(patch.status)
          : undefined;

      if (typeof patch.time === "string") {
        patch.time = normalizeTimeToHHMM(patch.time);
      }

      const effectivePatientId = patch.patient_id ?? previous?.patient_id;
      if (effectivePatientId && (patch.patient_id !== undefined || patch.price !== undefined)) {
        const fallbackPrice =
          patch.price !== undefined
            ? Number(patch.price) || 0
            : Number(previous?.price) || 0;
        patch.price = await resolvePatientAppointmentPrice(
          effectivePatientId,
          fallbackPrice
        );
      }

      let updatedRows: Array<{ id: string; status?: AppointmentStatus }> | null =
        null;
      let updateError: any = null;
      const statusCandidates =
        desiredStatus !== undefined ? buildStatusCandidates(desiredStatus) : [];
      const tries = statusCandidates.length ? statusCandidates : [undefined];

      for (const candidate of tries) {
        const patchToSend: any = { ...patch };
        if (candidate !== undefined) {
          patchToSend.status = candidate;
        } else if ("status" in patchToSend) {
          delete patchToSend.status;
        }

        const { data, error } = await supabase
          .from("appointments")
          .update(patchToSend)
          .eq("id", id)
          .select("id,status");

        if (!error && data && data.length > 0) {
          updatedRows = data as any;
          if (candidate === "agendado" || candidate === "pendente") {
            pendingStatusRef.current = candidate;
          }
          patch.status = (data[0] as any).status;
          break;
        }

        updateError = error;
        if (!isAppointmentStatusConstraintError(error)) {
          break;
        }
      }

      if (updateError && !updatedRows) throw updateError;
      if (!updatedRows || updatedRows.length === 0) {
        throw new Error("Agendamento não encontrado para atualização.");
      }

      // Corrige dados duplicados no mesmo slot (mesmo paciente+médico+data+hora),
      // evitando que a UI continue exibindo um "clone" com status antigo.
      if (patch.status !== undefined) {
        const slotDate = patch.date || previous?.date;
        const slotTime = patch.time || previous?.time;
        const slotPatientId = patch.patient_id || previous?.patient_id;
        const slotDoctorId = patch.doctor_id || previous?.doctor_id;

        if (slotDate && slotTime && slotPatientId && slotDoctorId) {
          const { data: sameSlotRows, error: sameSlotErr } = await supabase
            .from("appointments")
            .select("id,notes")
            .eq("date", slotDate)
            .eq("time", slotTime)
            .eq("patient_id", slotPatientId)
            .eq("doctor_id", slotDoctorId)
            .neq("id", id);

          if (!sameSlotErr && sameSlotRows?.length) {
            const duplicateIds = sameSlotRows
              .filter((row: any) => {
                return !parseAppointmentNotes(row?.notes).isRecurrenceOverride;
              })
              .map((row: any) => row.id)
              .filter(Boolean);

            if (duplicateIds.length) {
              const chunkSize = 20;
              for (let i = 0; i < duplicateIds.length; i += chunkSize) {
                const batch = duplicateIds.slice(i, i + chunkSize);
                const { error: dupErr } = await supabase
                  .from("appointments")
                  .update({ status: patch.status })
                  .in("id", batch);
                if (dupErr) throw dupErr;
              }
            }
          }
        }
      }

      // atualiza financeiro quando houver mudança relevante
      const shouldSyncFinancialRecord =
        patch.price !== undefined ||
        patch.status !== undefined ||
        patch.date !== undefined ||
        patch.type !== undefined ||
        patch.patient_id !== undefined ||
        patch.is_professional_meeting !== undefined;

      if (shouldSyncFinancialRecord && previous) {
        const appointmentForFinance: Partial<Appointment> & { id: string } = {
          ...previous,
          ...(patch as Partial<Appointment>),
          id,
          patient_id: patch.patient_id ?? previous.patient_id,
          doctor_id: patch.doctor_id ?? previous.doctor_id,
          date: patch.date ?? previous.date,
          time: patch.time ?? previous.time,
          type: patch.type ?? previous.type,
          price:
            patch.price !== undefined
              ? Number(patch.price) || 0
              : Number(previous.price) || 0,
          status:
            (patch.status as AppointmentStatus | undefined) ?? previous.status,
          is_professional_meeting:
            patch.is_professional_meeting ?? previous.is_professional_meeting,
        };
        await syncAppointmentFinancialRecord(appointmentForFinance);
      }

      if (patientIds) await trySyncAppointmentPatients(id, patientIds);
      if (doctorIds) await trySyncAppointmentDoctors(id, doctorIds);

      // O agendamento já está salvo no banco a partir daqui. As etapas abaixo
      // (cache otimista, WhatsApp, push, log) são best-effort: uma falha nelas
      // não pode fazer o save parecer que deu erro (e travar o painel aberto).
      try {
        // Atualização otimista local: garante que a agenda reflita o novo status
        // imediatamente, mesmo se houver atraso/falha em recarga posterior.
        setAppointments((prev) =>
          prev.map((apt) => {
            if (apt.id !== id) return apt;
            return {
              ...apt,
              ...(patch as Partial<Appointment>),
              patient_ids: patientIds ?? apt.patient_ids,
              doctor_ids: doctorIds ?? apt.doctor_ids,
              status:
                (patch.status as AppointmentStatus | undefined) ?? apt.status,
              time:
                typeof patch.time === "string" && patch.time
                  ? patch.time
                  : apt.time,
            };
          })
        );
        patchAppointmentInCache(id, patch as Partial<Appointment>);

        refreshAppointmentsInBackground();
        const effectivePatientIds =
          patientIds ?? previous?.patient_ids ?? [previous?.patient_id || ""];
        const effectiveDoctorIds =
          doctorIds ?? previous?.doctor_ids ?? [previous?.doctor_id || ""];
        const nextStatus =
          (patch.status as AppointmentStatus) || previous?.status || "agendado";
        const nextDate = patch.date || previous?.date || "";
        const nextTime = patch.time || previous?.time || "";

        const nextAppointment: Appointment = {
          ...(previous || ({} as Appointment)),
          ...(patch as Appointment),
          status: nextStatus,
          date: nextDate,
          time: nextTime,
        };

        let type: "update" | "cancel" | "reschedule" = "update";
        if (nextStatus === "cancelado") {
          type = "cancel";
        } else if (
          previous &&
          (previous.date !== nextDate ||
            normalizeTimeToHHMM(previous.time) !==
              normalizeTimeToHHMM(nextTime))
        ) {
          type = "reschedule";
        }

        notifyAppointmentWhatsApp({
          type,
          appointment: nextAppointment,
          previous,
          patientIds: effectivePatientIds.filter(Boolean),
          doctorIds: effectiveDoctorIds.filter(Boolean),
        });
        sendPushNotification({ type, appointment: nextAppointment });

        const { doctorsList, doctorMessage } = buildResponsibleAppointmentMessages({
          type,
          appointment: nextAppointment,
          previous,
          patientIds: effectivePatientIds.filter(Boolean),
          doctorIds: effectiveDoctorIds.filter(Boolean),
        });
        doctorsList.forEach((d) => {
          logDoctorNotification(d.id, type, doctorMessage, nextAppointment.id);
        });
      } catch (sideEffectErr: any) {
        console.warn("updateAppointment side-effects non-fatal:", sideEffectErr?.message || sideEffectErr);
      }
      return true;
    } catch (err: any) {
      console.error("updateAppointment:", err?.message || err);
      toast.error(err?.message || "Erro ao atualizar agendamento");
      return false;
    }
  };

  const deleteAppointment = async (id: string) => {
    try {
      const target = appointments.find((a) => a.id === id);
      if (target?.is_virtual || id.includes("::")) {
        toast.error(
          "Este é um agendamento recorrente. Exclua o agendamento original."
        );
        return false;
      }
      const previous = appointments.find((a) => a.id === id) || null;
      // apaga relações primeiro para não deixar lixo
      const { error: delPatientsErr } = await supabase
        .from("appointment_patients")
        .delete()
        .eq("appointment_id", id);
      if (delPatientsErr) {
        if (!isNonFatalRelationError(delPatientsErr, "appointment_patients")) {
          throw delPatientsErr;
        }
        console.warn(
          "delete appointment_patients non-fatal:",
          delPatientsErr?.message || delPatientsErr
        );
      }

      const { error: delDoctorsErr } = await supabase
        .from("appointment_doctors")
        .delete()
        .eq("appointment_id", id);
      if (delDoctorsErr) {
        if (!isNonFatalRelationError(delDoctorsErr, "appointment_doctors")) {
          throw delDoctorsErr;
        }
        console.warn(
          "delete appointment_doctors non-fatal:",
          delDoctorsErr?.message || delDoctorsErr
        );
      }

      const { error } = await supabase.from("appointments").delete().eq("id", id);
      if (error) throw error;

      refreshAppointmentsInBackground();
      if (previous) {
        const { doctorsList, doctorMessage } = buildResponsibleAppointmentMessages({
          type: "cancel",
          appointment: previous,
          previous,
          patientIds: previous.patient_ids ?? [previous.patient_id],
          doctorIds: previous.doctor_ids ?? [previous.doctor_id],
        });
        doctorsList.forEach((d) => {
          logDoctorNotification(d.id, "cancel", doctorMessage, previous.id);
        });
        notifyAppointmentWhatsApp({
          type: "cancel",
          appointment: previous,
          previous,
          patientIds: previous.patient_ids ?? [previous.patient_id],
          doctorIds: previous.doctor_ids ?? [previous.doctor_id],
        });
      }
      sendPushNotification({ type: "delete", appointment: previous ?? undefined });
      return true;
    } catch (err: any) {
      console.error("deleteAppointment:", err?.message || err);
      toast.error(err?.message || "Erro ao excluir agendamento");
      return false;
    }
  };

  const addFinancialRecord: AppContextType["addFinancialRecord"] = async (
    data
  ) => {
    try {
      const payload = {
        type: data.type,
        amount: Number(data.amount) || 0,
        description: data.description,
        category: data.category,
        date: data.date,
        status: data.status,
        appointment_id: data.appointment_id ?? null,
      };

      if (payload.appointment_id) {
        const { data: existingRecord, error: existingError } = await supabase
          .from("financial_records")
          .select("id")
          .eq("appointment_id", payload.appointment_id)
          .maybeSingle();
        if (existingError) throw existingError;

        if (existingRecord?.id) {
          const { data: updatedRecord, error } = await supabase
            .from("financial_records")
            .update(payload)
            .eq("id", existingRecord.id)
            .select("*")
            .single();
          if (error) throw error;
          applyFinancialRows(updatedRecord as FinancialRecord);
          refreshInBackground();
          return true;
        }
      }

      const { data: insertedRecord, error } = await supabase
        .from("financial_records")
        .insert([payload])
        .select("*")
        .single();
      if (error) throw error;

      applyFinancialRows(insertedRecord as FinancialRecord);
      refreshInBackground();
      return true;
    } catch (err: any) {
      console.error("addFinancialRecord:", err?.message || err);
      toast.error(err?.message || "Erro ao adicionar registro financeiro");
      return false;
    }
  };

  const updateFinancialRecord: AppContextType["updateFinancialRecord"] = async (
    id,
    data
  ) => {
    try {
      const patch: Partial<FinancialRecord> = { ...data };
      if (patch.amount !== undefined) {
        patch.amount = Number(patch.amount) || 0;
      }
      const { data: updatedRecord, error } = await supabase
        .from("financial_records")
        .update(patch)
        .eq("id", id)
        .select("*")
        .single();
      if (error) throw error;
      applyFinancialRows(updatedRecord as FinancialRecord);

      if (patch.status === "pago" || patch.status === "pendente") {
        createInternalNotification({
          userId: null,
          title: patch.status === "pago" ? "Pagamento confirmado" : "Pagamento pendente",
          message: `Registro financeiro atualizado para ${patch.status}.`,
          type: patch.status === "pago" ? "payment.confirmed" : "payment.pending",
          entity: "financial_records",
          entityId: id,
        });
      }
      refreshInBackground();
      return true;
    } catch (err: any) {
      console.error("updateFinancialRecord:", err?.message || err);
      toast.error(err?.message || "Erro ao atualizar registro financeiro");
      return false;
    }
  };

  const deleteFinancialRecord: AppContextType["deleteFinancialRecord"] = async (
    id
  ) => {
    try {
      const { error } = await supabase
        .from("financial_records")
        .delete()
        .eq("id", id);
      if (error) throw error;

      setFinancialRecords((prev) => prev.filter((record) => record.id !== id));
      refreshInBackground();
      return true;
    } catch (err: any) {
      console.error("deleteFinancialRecord:", err?.message || err);
      toast.error(err?.message || "Erro ao excluir registro financeiro");
      return false;
    }
  };

  const saveServicesLocal = (list: Service[]) => {
    if (typeof window === "undefined") return;
    safeLocalStorageSet(SERVICES_KEY, JSON.stringify(list));
  };

  const addService: AppContextType["addService"] = async (data) => {
    try {
      const newItem: Service = {
        id: crypto.randomUUID(),
        name: String(data.name || "").trim(),
        description: data.description ? String(data.description) : "",
        price: Number(data.price) || 0,
        duration: Number(data.duration) || 60,
        category: data.category ? String(data.category) : "Outros",
        is_active: data.is_active !== false,
        created_at: new Date().toISOString(),
      };
      setServices((prev) => {
        const next = [newItem, ...prev];
        saveServicesLocal(next);
        return next;
      });
      toast.success("Serviço criado.");
      return true;
    } catch (err: any) {
      console.error("addService:", err?.message || err);
      toast.error(err?.message || "Erro ao criar serviço");
      return false;
    }
  };

  const updateService: AppContextType["updateService"] = async (id, data) => {
    try {
      setServices((prev) => {
        const next = prev.map((s) =>
          s.id === id
            ? {
                ...s,
                ...data,
                price: data.price !== undefined ? Number(data.price) || 0 : s.price,
                duration:
                  data.duration !== undefined ? Number(data.duration) || 60 : s.duration,
              }
            : s
        );
        saveServicesLocal(next);
        return next;
      });
      toast.success("Serviço atualizado.");
      return true;
    } catch (err: any) {
      console.error("updateService:", err?.message || err);
      toast.error(err?.message || "Erro ao atualizar serviço");
      return false;
    }
  };

  const deleteService: AppContextType["deleteService"] = async (id) => {
    try {
      setServices((prev) => {
        const next = prev.filter((s) => s.id !== id);
        saveServicesLocal(next);
        return next;
      });
      toast.success("Serviço removido.");
      return true;
    } catch (err: any) {
      console.error("deleteService:", err?.message || err);
      toast.error(err?.message || "Erro ao remover serviço");
      return false;
    }
  };

  /* ======================================================
     PROVIDER
====================================================== */

  return (
    <AppContext.Provider
      value={{
        users,
        doctors,
        patients,
        appointments,
        recurrences,
        financialRecords,
        medicalRecords,
        services,
        loading,
        error,
        reloadAll: loadAll,
        addUser,
        updateUser,
        deleteUser,
        addAppointment,
        updateAppointment,
        deleteAppointment,
        addFinancialRecord,
        updateFinancialRecord,
        deleteFinancialRecord,
        addService,
        updateService,
        deleteService,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

/* ======================================================
   HOOK
====================================================== */

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error("useApp deve ser usado dentro do AppProvider");
  }
  return ctx;
}
