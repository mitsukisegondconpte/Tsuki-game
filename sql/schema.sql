-- Schéma Supabase pour tsuki-games. À exécuter dans l'éditeur SQL d'un projet SÉPARÉ de l'app web.
-- La clé « service role » (côté serveur du bot uniquement) contourne la RLS : aucune politique n'est donc créée.
-- Ne jamais exposer cette clé dans un dépôt ou dans un navigateur.

create table if not exists public.players (
  group_id  text not null,
  user_id   text not null,
  name      text,
  wins      int  not null default 0,
  games     int  not null default 0,
  streak    int  not null default 0,
  last_day  date,
  badges    text[] not null default '{}',
  primary key (group_id, user_id)
);

-- Une ligne par joueur et par période : 'all', 'd:2026-12-20', 'w:2026-W51', 'm:2026-12'.
-- Une nouvelle semaine ou un nouveau mois crée simplement de nouvelles lignes (remise à zéro automatique).
create table if not exists public.player_xp (
  group_id text not null,
  user_id  text not null,
  period   text not null,
  xp       numeric(12,1) not null default 0,
  primary key (group_id, user_id, period)
);
create index if not exists player_xp_top_idx on public.player_xp (group_id, period, xp desc);

create table if not exists public.personnages (
  id         serial primary key,
  nom        text not null unique,
  alias      jsonb not null default '[]',
  categorie  text,
  univers    text,
  difficulte text,
  indices    jsonb not null
);

-- Activation manuelle de l'XP par groupe (désactivée par défaut) : commande .xp on / .xp off.
create table if not exists public.group_settings (
  group_id   text primary key,
  xp_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);

-- Règles par groupe (v1.7) : créole interdit (.interdit creole).
alter table public.group_settings add column if not exists creole_ban boolean not null default false;

-- Journal des messages automatiques déjà envoyés : une clé ne peut être « réservée » qu'une seule fois,
-- ce qui évite les doublons (redémarrage du bot, plusieurs sessions ou plusieurs instances).
create table if not exists public.sent_log (
  key     text primary key,
  sent_at timestamptz not null default now()
);

-- Ajout groupé d'XP : le bot envoie ses compteurs par lots (jamais une écriture par message).
create or replace function public.add_xp(rows jsonb)
returns void
language sql
as $$
  insert into public.player_xp (group_id, user_id, period, xp)
  select r->>'group_id', r->>'user_id', r->>'period', (r->>'xp')::numeric
  from jsonb_array_elements(rows) as r
  on conflict (group_id, user_id, period)
  do update set xp = public.player_xp.xp + excluded.xp;
$$;

alter table public.players     enable row level security;
alter table public.player_xp   enable row level security;
alter table public.personnages enable row level security;
alter table public.group_settings enable row level security;
alter table public.sent_log enable row level security;

revoke all on function public.add_xp(jsonb) from public, anon, authenticated;
