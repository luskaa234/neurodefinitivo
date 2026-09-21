"use client";

import React, { useMemo } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useApp } from "@/contexts/AppContext";
import { formatDateBR, nowLocal } from "@/utils/date";

type AppointmentStatus =
  | "pendente"
  | "agendado"
  | "confirmado"
  | "realizado"
  | "cancelado"
  | "falta";

const statusVariant: Record<
  AppointmentStatus,
  "default" | "secondary" | "outline" | "destructive"
> = {
  confirmado: "default",
  pendente: "secondary",
  agendado: "secondary",
  realizado: "outline",
  cancelado: "destructive",
  falta: "destructive",
};

interface PatientDashboardProps {
  patientId: string;
}

export function PatientDashboard({ patientId }: PatientDashboardProps) {
  const { appointments, doctors } = useApp();

  const patientAppointments = appointments.filter(
    (apt) => apt.patient_id === patientId || (apt.patient_ids || []).includes(patientId)
  );

  const todayKey = nowLocal().toISOString().slice(0, 10);

  const stats = useMemo(() => {
    const upcoming = patientAppointments.filter(
      (apt) => apt.status !== "cancelado" && apt.date >= todayKey
    ).length;
    const completed = patientAppointments.filter(
      (apt) => apt.status === "realizado"
    ).length;
    const pending = patientAppointments.filter(
      (apt) => apt.status === "pendente" || apt.status === "agendado"
    ).length;
    const confirmed = patientAppointments.filter(
      (apt) => apt.status === "confirmado"
    ).length;

    return { upcoming, completed, pending, confirmed };
  }, [patientAppointments, todayKey]);

  const getDoctorName = (doctorId: string) => {
    const doctor = doctors.find((d) => d.id === doctorId);
    return doctor?.name || "Medico";
  };

  return (
    <div className="space-y-6 px-2 sm:px-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="border border-blue-100 bg-blue-50/60">
          <CardHeader className="pb-2">
            <CardDescription>Proximas</CardDescription>
            <CardTitle className="text-2xl">{stats.upcoming}</CardTitle>
          </CardHeader>
        </Card>
        <Card className="border border-emerald-100 bg-emerald-50/60">
          <CardHeader className="pb-2">
            <CardDescription>Realizadas</CardDescription>
            <CardTitle className="text-2xl">{stats.completed}</CardTitle>
          </CardHeader>
        </Card>
        <Card className="border border-amber-100 bg-amber-50/60">
          <CardHeader className="pb-2">
            <CardDescription>Pendentes</CardDescription>
            <CardTitle className="text-2xl">{stats.pending}</CardTitle>
          </CardHeader>
        </Card>
        <Card className="border border-purple-100 bg-purple-50/60">
          <CardHeader className="pb-2">
            <CardDescription>Confirmadas</CardDescription>
            <CardTitle className="text-2xl">{stats.confirmed}</CardTitle>
          </CardHeader>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Minhas Consultas</CardTitle>
          <CardDescription>Resumo das consultas agendadas</CardDescription>
        </CardHeader>
        <CardContent>
          {patientAppointments.length > 0 ? (
            <>
              <div className="space-y-3 md:hidden">
                {patientAppointments.map((apt) => (
                  <div key={apt.id} className="rounded-lg border p-3">
                    <div className="flex items-center justify-between">
                      <p className="font-medium">
                        {formatDateBR(apt.date)} - {apt.time}
                      </p>
                      <Badge
                        variant={
                          statusVariant[apt.status as AppointmentStatus] ||
                          "secondary"
                        }
                      >
                        {apt.status}
                      </Badge>
                    </div>
                    <p className="mt-1 text-sm text-gray-600">
                      {getDoctorName(apt.doctor_id)}
                    </p>
                  </div>
                ))}
              </div>
              <div className="hidden md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Data</TableHead>
                      <TableHead>Hora</TableHead>
                      <TableHead>Medico</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {patientAppointments.map((apt) => (
                      <TableRow key={apt.id}>
                        <TableCell>{formatDateBR(apt.date)}</TableCell>
                        <TableCell>{apt.time}</TableCell>
                        <TableCell>{getDoctorName(apt.doctor_id)}</TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              statusVariant[apt.status as AppointmentStatus] ||
                              "secondary"
                            }
                          >
                            {apt.status}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          ) : (
            <p className="py-6 text-center text-gray-500">
              Nenhuma consulta encontrada.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default PatientDashboard;
