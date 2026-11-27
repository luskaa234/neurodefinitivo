-- =====================================================================
-- SEGURANÇA, PARTE 2 de 2: apagar as senhas abertas e trancar o banco
-- =====================================================================
-- Rode DEPOIS que a versão nova do sistema estiver publicada e você
-- tiver conseguido entrar com o seu usuário nela.
--
-- O que faz:
--   * copia para o login do Supabase quem ganhou senha depois da parte 1;
--   * APAGA a coluna de senhas abertas (password) da tabela users;
--   * apaga TODAS as regras de acesso antigas (que deixavam qualquer
--     pessoa ler tudo) e cria as novas:
--       - quem não está logado: não vê nada;
--       - equipe (admin, financeiro, agendamento, médico): vê e altera os
--         dados da clínica;
--       - prontuários e avaliações: só admin e médico;
--       - tabela de valores e seus históricos: só admin;
--       - usuários administradores: só outro admin altera;
--       - paciente: só os próprios dados.
--
-- Se der qualquer erro, nada é alterado (tudo roda numa transação só).
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Últimas senhas para o login do Supabase e conferência
-- ---------------------------------------------------------------------
select * from public.app_migrar_senhas();

do $$
declare
  v_faltando integer;
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'users' and column_name = 'password'
  ) then
    execute $q$
      select count(*) from public.users u
      where u.password is not null and u.password::text <> ''
        and u.email is not null and trim(u.email) <> ''
        and not exists (select 1 from auth.users a where a.id = u.id)
    $q$ into v_faltando;

    if v_faltando > 0 then
      raise exception 'Ainda há % usuário(s) com senha sem login no Supabase. Nada foi alterado.', v_faltando;
    end if;

    alter table public.users drop column password;
  end if;
end $$;

drop function if exists public.app_migrar_senhas();

-- ---------------------------------------------------------------------
-- 2. Apaga todas as regras antigas e liga a proteção em todas as tabelas
-- ---------------------------------------------------------------------
do $$
declare
  t record;
  p record;
begin
  for t in
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
  loop
    execute format('alter table public.%I enable row level security', t.relname);
    for p in
      select policyname from pg_policies
      where schemaname = 'public' and tablename = t.relname
    loop
      execute format('drop policy %I on public.%I', p.policyname, t.relname);
    end loop;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 3. Regras novas
-- ---------------------------------------------------------------------
do $$
declare
  t record;
  especiais text[] := array[
    'users',
    'medical_records', 'evaluations',
    'tabela_valores', 'historico_tabela_valores', 'logs_financeiros_administrativos',
    'app_settings', 'push_subscriptions'
  ];
  tem_tabela boolean;
  tem_coluna boolean;
begin
  -- 3a. Regra padrão: a equipe da clínica acessa; mais ninguém.
  for t in
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
      and c.relname <> all (especiais)
  loop
    execute format(
      'create policy equipe_acesso on public.%I for all to authenticated using (public.app_is_staff()) with check (public.app_is_staff())',
      t.relname
    );
  end loop;

  -- 3b. Usuários
  execute $p$
    create policy usuarios_ver on public.users for select to authenticated
    using (
      public.app_is_staff()
      or id = auth.uid()
      or (public.app_current_role() = 'paciente' and role = 'medico')
    )
  $p$;
  execute $p$
    create policy usuarios_criar on public.users for insert to authenticated
    with check (public.app_is_admin() or (public.app_is_staff() and role <> 'admin'))
  $p$;
  execute $p$
    create policy usuarios_alterar on public.users for update to authenticated
    using (public.app_is_admin() or (public.app_is_staff() and role <> 'admin') or id = auth.uid())
    with check (public.app_is_admin() or (public.app_is_staff() and role <> 'admin') or id = auth.uid())
  $p$;
  execute $p$
    create policy usuarios_excluir on public.users for delete to authenticated
    using (public.app_is_admin() or (public.app_is_staff() and role <> 'admin'))
  $p$;

  -- 3c. Prontuários e avaliações: admin e médico; paciente vê os próprios.
  select exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'medical_records') into tem_tabela;
  if tem_tabela then
    execute $p$
      create policy prontuario_clinico on public.medical_records for all to authenticated
      using (public.app_can_see_clinical()) with check (public.app_can_see_clinical())
    $p$;
    select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'medical_records' and column_name = 'patient_id') into tem_coluna;
    if tem_coluna then
      execute $p$
        create policy prontuario_paciente on public.medical_records for select to authenticated
        using (public.app_current_role() = 'paciente' and patient_id = auth.uid())
      $p$;
    end if;
  end if;

  select exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'evaluations') into tem_tabela;
  if tem_tabela then
    execute $p$
      create policy avaliacao_clinico on public.evaluations for all to authenticated
      using (public.app_can_see_clinical()) with check (public.app_can_see_clinical())
    $p$;
    select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'evaluations' and column_name = 'medical_record_id') into tem_coluna;
    if tem_coluna and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'medical_records' and column_name = 'patient_id') then
      execute $p$
        create policy avaliacao_paciente on public.evaluations for select to authenticated
        using (
          public.app_current_role() = 'paciente'
          and medical_record_id in (select m.id from public.medical_records m where m.patient_id = auth.uid())
        )
      $p$;
    end if;
  end if;

  -- 3d. Tabela de valores e históricos: só admin.
  for t in
    select table_name as relname from information_schema.tables
    where table_schema = 'public'
      and table_name in ('tabela_valores', 'historico_tabela_valores', 'logs_financeiros_administrativos')
  loop
    execute format(
      'create policy somente_admin on public.%I for all to authenticated using (public.app_is_admin()) with check (public.app_is_admin())',
      t.relname
    );
  end loop;

  -- 3e. Configurações: equipe lê, admin altera. Inscrições de aviso no
  --     celular: só pelo servidor (nenhuma regra = ninguém pelo navegador).
  if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'app_settings') then
    execute 'create policy configuracoes_ver on public.app_settings for select to authenticated using (public.app_is_staff())';
    execute 'create policy configuracoes_alterar on public.app_settings for all to authenticated using (public.app_is_admin()) with check (public.app_is_admin())';
  end if;

  -- 3f. O que o paciente pode ver além disso (só os próprios dados).
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'appointments' and column_name = 'patient_id') then
    if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'appointment_patients' and column_name = 'patient_id') then
      execute $p$
        create policy agendamento_paciente on public.appointments for select to authenticated
        using (
          public.app_current_role() = 'paciente'
          and (
            patient_id = auth.uid()
            or id in (select ap.appointment_id from public.appointment_patients ap where ap.patient_id = auth.uid())
          )
        )
      $p$;
      execute $p$
        create policy vinculo_paciente on public.appointment_patients for select to authenticated
        using (public.app_current_role() = 'paciente' and patient_id = auth.uid())
      $p$;
    else
      execute $p$
        create policy agendamento_paciente on public.appointments for select to authenticated
        using (public.app_current_role() = 'paciente' and patient_id = auth.uid())
      $p$;
    end if;

    if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'appointment_doctors' and column_name = 'appointment_id') then
      execute $p$
        create policy medico_do_agendamento_paciente on public.appointment_doctors for select to authenticated
        using (
          public.app_current_role() = 'paciente'
          and appointment_id in (select a.id from public.appointments a where a.patient_id = auth.uid())
        )
      $p$;
    end if;
  end if;

  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'patients' and column_name = 'user_id') then
    execute $p$
      create policy ficha_paciente on public.patients for select to authenticated
      using (public.app_current_role() = 'paciente' and user_id = auth.uid())
    $p$;
  end if;

  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'internal_notifications' and column_name = 'user_id') then
    execute $p$
      create policy avisos_proprios on public.internal_notifications for all to authenticated
      using (user_id = auth.uid()) with check (user_id = auth.uid())
    $p$;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 4. Ninguém vira administrador nem se reativa sozinho
-- ---------------------------------------------------------------------
create or replace function public.app_proteger_usuario()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Servidor (chave de serviço) e SQL Editor não têm auth.uid(): liberados.
  if auth.uid() is null or public.app_is_admin() then
    return new;
  end if;

  if new.role = 'admin' and (tg_op = 'INSERT' or old.role is distinct from 'admin') then
    raise exception 'Só um administrador pode criar ou promover administradores.';
  end if;

  if tg_op = 'UPDATE' and new.id = auth.uid() and not public.app_is_staff() then
    if new.role is distinct from old.role or new.is_active is distinct from old.is_active then
      raise exception 'Você não pode alterar o seu próprio perfil de acesso.';
    end if;
  end if;

  if tg_op = 'UPDATE' and new.id = auth.uid() and new.role is distinct from old.role then
    raise exception 'Você não pode alterar o seu próprio perfil de acesso.';
  end if;

  return new;
end;
$$;

drop trigger if exists app_proteger_usuario on public.users;
create trigger app_proteger_usuario
before insert or update on public.users
for each row execute function public.app_proteger_usuario();

commit;
