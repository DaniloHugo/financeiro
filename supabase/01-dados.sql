-- Dados pessoais do app: uma linha por usuário, só o próprio dono lê e grava.
create table if not exists public.dados (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  conteudo jsonb not null,
  atualizado_em timestamptz not null default now()
);

alter table public.dados enable row level security;

drop policy if exists "dono le" on public.dados;
drop policy if exists "dono insere" on public.dados;
drop policy if exists "dono atualiza" on public.dados;
drop policy if exists "dono apaga" on public.dados;

create policy "dono le" on public.dados for select to authenticated using ((select auth.uid()) = user_id);
create policy "dono insere" on public.dados for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "dono atualiza" on public.dados for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "dono apaga" on public.dados for delete to authenticated using ((select auth.uid()) = user_id);

revoke all on public.dados from anon;
grant select, insert, update, delete on public.dados to authenticated;
