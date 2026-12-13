-- ============================================================================
-- CodeMentor AI — Supabase PostgreSQL Schema
-- ============================================================================

-- 1. PROFILES (extends Supabase Auth users)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  preferred_language text not null default 'Python'
    check (preferred_language in ('C', 'Python', 'Java')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. CODE_RUNS (Error Detective & Code Explainer history)
create table if not exists public.code_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  language text not null check (language in ('C', 'Python', 'Java')),
  tool text not null check (tool in ('detective', 'explain')),
  code text not null,
  findings jsonb not null default '[]'::jsonb,
  summary text,
  created_at timestamptz not null default now()
);

-- 3. MENTOR_MESSAGES (Coding Mentor chat history)
create table if not exists public.mentor_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  language text not null check (language in ('C', 'Python', 'Java')),
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  created_at timestamptz not null default now()
);

-- 4. QUIZ_ATTEMPTS (Practice Zone & My Progress)
create table if not exists public.quiz_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  language text not null check (language in ('C', 'Python', 'Java')),
  question text not null,
  is_correct boolean not null,
  created_at timestamptz not null default now()
);

-- ============================================================================
-- INDEXES (for fast per-user queries & history sorting)
-- ============================================================================
create index if not exists idx_code_runs_user_created
  on public.code_runs (user_id, created_at desc);

create index if not exists idx_mentor_messages_user_created
  on public.mentor_messages (user_id, created_at asc);

create index if not exists idx_quiz_attempts_user_created
  on public.quiz_attempts (user_id, created_at desc);

-- ============================================================================
-- AUTO-UPDATE updated_at TRIGGER FOR PROFILES
-- ============================================================================
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

-- ============================================================================
-- ROW LEVEL SECURITY (RLS)
-- ============================================================================
alter table public.profiles enable row level security;
alter table public.code_runs enable row level security;
alter table public.mentor_messages enable row level security;
alter table public.quiz_attempts enable row level security;

-- Profiles: users can only view, insert, and update their own profile
create policy "profiles_select_own" on public.profiles
  for select using (auth.uid() = id);

create policy "profiles_insert_own" on public.profiles
  for insert with check (auth.uid() = id);

create policy "profiles_update_own" on public.profiles
  for update using (auth.uid() = id) with check (auth.uid() = id);

-- Code Runs: users can only access their own runs
create policy "code_runs_all_own" on public.code_runs
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Mentor Messages: users can only access their own chat messages
create policy "mentor_messages_all_own" on public.mentor_messages
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Quiz Attempts: users can only access their own quiz attempts
create policy "quiz_attempts_all_own" on public.quiz_attempts
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
