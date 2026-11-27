-- =====================================================================
-- SEGURANÇA, PARTE 1 de 2: copiar as senhas para o login do Supabase
-- =====================================================================
-- Rode este arquivo inteiro no SQL Editor do Supabase ANTES de publicar
-- a versão nova do sistema. Ele não quebra nada: o sistema antigo
-- continua funcionando até a parte 2.
--
-- O que faz:
--   * cria um login no Supabase Auth para cada usuário que tem senha,
--     com o MESMO código (id) e a senha embaralhada (bcrypt);
--   * cria as funções que as regras de acesso da parte 2 usam.
--
-- Pode rodar mais de uma vez: quem já tem login é pulado.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- Funções de apoio (usadas pelas regras de acesso)
-- ---------------------------------------------------------------------
create or replace function public.app_current_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select u.role::text
  from public.users u
  where u.id = auth.uid()
    and coalesce(u.is_active, true)
$$;

create or replace function public.app_is_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.app_current_role() in ('admin', 'financeiro', 'agendamento', 'medico'), false)
$$;

create or replace function public.app_is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.app_current_role() = 'admin', false)
$$;

-- Prontuários e avaliações: só administrador e médico.
create or replace function public.app_can_see_clinical()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.app_current_role() in ('admin', 'medico'), false)
$$;

revoke all on function public.app_current_role() from public, anon;
revoke all on function public.app_is_staff() from public, anon;
revoke all on function public.app_is_admin() from public, anon;
revoke all on function public.app_can_see_clinical() from public, anon;
grant execute on function public.app_current_role() to authenticated, service_role;
grant execute on function public.app_is_staff() to authenticated, service_role;
grant execute on function public.app_is_admin() to authenticated, service_role;
grant execute on function public.app_can_see_clinical() to authenticated, service_role;

-- ---------------------------------------------------------------------
-- Copia as senhas para o Supabase Auth (embaralhadas)
-- ---------------------------------------------------------------------
create or replace function public.app_migrar_senhas()
returns table (criados integer, ja_tinham integer, sem_senha integer)
language plpgsql
security definer
set search_path = public, extensions, auth
as $$
declare
  r record;
  v_criados integer := 0;
  v_ja_tinham integer := 0;
  v_sem_senha integer := 0;
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'users' and column_name = 'password'
  ) then
    return query select 0, 0, 0;
    return;
  end if;

  for r in execute $q$
    select id, lower(trim(email)) as email, password::text as password, name
    from public.users
    where email is not null and trim(email) <> ''
  $q$
  loop
    if r.password is null or r.password = '' then
      v_sem_senha := v_sem_senha + 1;
      continue;
    end if;

    if exists (select 1 from auth.users a where a.id = r.id) then
      v_ja_tinham := v_ja_tinham + 1;
      continue;
    end if;

    if exists (select 1 from auth.users a where lower(a.email) = r.email) then
      raise exception 'O e-mail % já tem um login no Supabase ligado a outro usuário. Nada foi alterado. Apague esse login em Authentication > Users e rode de novo.', r.email;
    end if;

    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password,
      email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
      created_at, updated_at,
      confirmation_token, recovery_token, email_change_token_new, email_change
    ) values (
      '00000000-0000-0000-0000-000000000000', r.id, 'authenticated', 'authenticated', r.email,
      extensions.crypt(r.password, extensions.gen_salt('bf', 10)),
      now(), '{"provider":"email","providers":["email"]}'::jsonb,
      jsonb_build_object('name', r.name),
      now(), now(),
      '', '', '', ''
    );

    insert into auth.identities (
      id, provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at
    ) values (
      gen_random_uuid(), r.id::text, r.id,
      jsonb_build_object('sub', r.id::text, 'email', r.email, 'email_verified', true),
      'email', now(), now(), now()
    );

    v_criados := v_criados + 1;
  end loop;

  return query select v_criados, v_ja_tinham, v_sem_senha;
end;
$$;

revoke all on function public.app_migrar_senhas() from public, anon, authenticated;

select * from public.app_migrar_senhas();

commit;
