-- Casa compartilhada: contas da casa que mais de uma pessoa vê e edita.
-- Os dados pessoais de cada um continuam na tabela "dados", visível só para o dono.

create table if not exists public.casas (
  id uuid primary key default gen_random_uuid(),
  nome text not null default 'Nossa casa',
  criado_por uuid not null default auth.uid() references auth.users(id) on delete cascade,
  criado_em timestamptz not null default now()
);

create table if not exists public.casa_membros (
  casa_id uuid not null references public.casas(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  email text,
  nome text,
  papel text not null default 'membro' check (papel in ('dono', 'membro')),
  entrou_em timestamptz not null default now(),
  primary key (casa_id, user_id)
);

create table if not exists public.casa_dados (
  casa_id uuid primary key references public.casas(id) on delete cascade,
  conteudo jsonb not null default '{}'::jsonb,
  atualizado_em timestamptz not null default now(),
  atualizado_por uuid default auth.uid()
);

alter table public.casas enable row level security;
alter table public.casa_membros enable row level security;
alter table public.casa_dados enable row level security;

-- "Eu sou membro desta casa?" (security definer para não entrar em loop nas regras da própria tabela de membros)
create or replace function public.sou_membro(c uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.casa_membros where casa_id = c and user_id = (select auth.uid()));
$$;

drop policy if exists "membro ve a casa" on public.casas;
drop policy if exists "membro renomeia a casa" on public.casas;
drop policy if exists "membro ve os membros" on public.casa_membros;
drop policy if exists "membro le dados da casa" on public.casa_dados;
drop policy if exists "membro grava dados da casa" on public.casa_dados;
drop policy if exists "membro atualiza dados da casa" on public.casa_dados;

create policy "membro ve a casa" on public.casas for select to authenticated using (public.sou_membro(id));
create policy "membro renomeia a casa" on public.casas for update to authenticated using (public.sou_membro(id)) with check (public.sou_membro(id));
create policy "membro ve os membros" on public.casa_membros for select to authenticated using (public.sou_membro(casa_id));
create policy "membro le dados da casa" on public.casa_dados for select to authenticated using (public.sou_membro(casa_id));
create policy "membro grava dados da casa" on public.casa_dados for insert to authenticated with check (public.sou_membro(casa_id));
create policy "membro atualiza dados da casa" on public.casa_dados for update to authenticated using (public.sou_membro(casa_id)) with check (public.sou_membro(casa_id));
-- Entrar, convidar e remover membros só pelas funções abaixo (com as próprias checagens).

create or replace function public.criar_casa(nome_casa text default 'Nossa casa', meu_nome text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare nova uuid; eu uuid := auth.uid();
begin
  if eu is null then raise exception 'precisa estar logado'; end if;
  insert into public.casas (nome, criado_por) values (coalesce(nullif(trim(nome_casa), ''), 'Nossa casa'), eu) returning id into nova;
  insert into public.casa_membros (casa_id, user_id, email, nome, papel)
    select nova, eu, u.email, meu_nome, 'dono' from auth.users u where u.id = eu;
  insert into public.casa_dados (casa_id, conteudo) values (nova, '{"versao":1,"contas":[],"pagamentos":{},"valoresMes":{},"anexos":[]}'::jsonb);
  return nova;
end $$;

-- Convida alguém que JÁ tem conta no app, pelo e-mail. Só quem é membro pode convidar.
create or replace function public.adicionar_membro(c uuid, email_pessoa text, nome_pessoa text default null) returns text
language plpgsql security definer set search_path = public as $$
declare alvo uuid; alvo_email text;
begin
  if not public.sou_membro(c) then raise exception 'sem permissão'; end if;
  select id, email into alvo, alvo_email from auth.users where lower(email) = lower(trim(email_pessoa));
  if alvo is null then return 'nao_encontrado'; end if;
  insert into public.casa_membros (casa_id, user_id, email, nome) values (c, alvo, alvo_email, nome_pessoa)
    on conflict (casa_id, user_id) do update set nome = coalesce(excluded.nome, public.casa_membros.nome);
  return 'ok';
end $$;

-- Remove um membro (só o dono). Ninguém remove o dono.
create or replace function public.remover_membro(c uuid, pessoa uuid) returns text
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.casa_membros where casa_id = c and user_id = auth.uid() and papel = 'dono') then
    raise exception 'só o dono da casa pode remover pessoas';
  end if;
  delete from public.casa_membros where casa_id = c and user_id = pessoa and papel <> 'dono';
  return 'ok';
end $$;

revoke all on public.casas, public.casa_membros, public.casa_dados from anon;
grant select, update on public.casas to authenticated;
grant select on public.casa_membros to authenticated;
grant select, insert, update on public.casa_dados to authenticated;
revoke execute on function public.sou_membro(uuid), public.criar_casa(text, text), public.adicionar_membro(uuid, text, text), public.remover_membro(uuid, uuid) from public, anon;
grant execute on function public.sou_membro(uuid), public.criar_casa(text, text), public.adicionar_membro(uuid, text, text), public.remover_membro(uuid, uuid) to authenticated;

-- Arquivos das contas (PDF/foto da conta de luz etc.): pasta = id da casa; só membros acessam.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('casa', 'casa', false, 10485760, array['application/pdf', 'image/jpeg', 'image/png', 'image/heic', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "casa: membro ve arquivos" on storage.objects;
drop policy if exists "casa: membro envia arquivos" on storage.objects;
drop policy if exists "casa: membro apaga arquivos" on storage.objects;
create policy "casa: membro ve arquivos" on storage.objects for select to authenticated
  using (bucket_id = 'casa' and public.sou_membro(((storage.foldername(name))[1])::uuid));
create policy "casa: membro envia arquivos" on storage.objects for insert to authenticated
  with check (bucket_id = 'casa' and public.sou_membro(((storage.foldername(name))[1])::uuid));
create policy "casa: membro apaga arquivos" on storage.objects for delete to authenticated
  using (bucket_id = 'casa' and public.sou_membro(((storage.foldername(name))[1])::uuid));
