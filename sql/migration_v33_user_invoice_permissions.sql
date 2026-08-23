-- v33: per-user invoice identity + per-user screen permissions.
-- Additive: existing roles and data remain intact.
begin;

alter table public.profiles add column if not exists allowed_routes jsonb;
alter table public.profiles add column if not exists invoice_prefix text;

-- Existing repair installations already widen the role check to technician,
-- but keep this migration safe on older databases too.
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('admin','manager','cashier','technician'));

-- Assign stable user invoice codes only to users that do not have one yet.
with numbered as (
  select id, role,
         row_number() over (partition by role order by created_at nulls last, id) as n
  from public.profiles
  where invoice_prefix is null or trim(invoice_prefix) = ''
)
update public.profiles p
set invoice_prefix = case numbered.role
  when 'admin' then 'A'
  when 'manager' then 'M'
  when 'cashier' then 'C'
  when 'technician' then 'F'
  else 'C'
end || lpad(numbered.n::text, 2, '0')
from numbered
where p.id = numbered.id;

-- Replace the existing provisioning RPC with the same auth flow plus the two
-- user-specific settings. The old overload is removed so sync has one clear API.
drop function if exists public.provision_pos_user(uuid,text,text,text,text,text,uuid,boolean,boolean);
create or replace function public.provision_pos_user(
  p_user_id uuid,
  p_username text,
  p_email text,
  p_password text default null,
  p_full_name text default '',
  p_role text default 'cashier',
  p_branch_id uuid default null,
  p_is_active boolean default true,
  p_is_owner_admin boolean default false,
  p_allowed_routes jsonb default null,
  p_invoice_prefix text default null
)
returns public.profiles
language plpgsql
security definer
set search_path = public, auth, extensions
as $$
declare result public.profiles;
begin
  if not public.is_admin() then raise exception 'permission denied'; end if;
  if p_username is null or length(trim(p_username)) < 3 then raise exception 'invalid username'; end if;
  if p_role not in ('admin','manager','cashier','technician') then raise exception 'invalid role'; end if;
  if p_role <> 'admin' and p_branch_id is null then raise exception 'branch required'; end if;

  if exists (select 1 from auth.users where id = p_user_id) then
    update auth.users
      set instance_id = coalesce(instance_id, '00000000-0000-0000-0000-000000000000'::uuid),
          email = coalesce(nullif(trim(p_email), ''), email),
          encrypted_password = case when p_password is null then encrypted_password else crypt(p_password, gen_salt('bf', 10)) end,
          email_confirmed_at = coalesce(email_confirmed_at, now()),
          confirmation_token = coalesce(confirmation_token, ''),
          recovery_token = coalesce(recovery_token, ''),
          email_change_token_new = coalesce(email_change_token_new, ''),
          email_change_token_current = coalesce(email_change_token_current, ''),
          email_change = coalesce(email_change, ''),
          is_sso_user = coalesce(is_sso_user, false),
          is_anonymous = coalesce(is_anonymous, false),
          banned_until = case when p_is_active then null else now() + interval '100 years' end,
          raw_user_meta_data = jsonb_build_object('full_name', p_full_name, 'username', lower(trim(p_username)), 'role', p_role),
          updated_at = now()
    where id = p_user_id;
  else
    if p_password is null then raise exception 'password required for new user'; end if;
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      confirmation_token, recovery_token, email_change_token_new, email_change_token_current, email_change,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    values ('00000000-0000-0000-0000-000000000000'::uuid, p_user_id, 'authenticated', 'authenticated',
      coalesce(nullif(trim(p_email), ''), p_user_id::text || '@internal.pos'), crypt(p_password, gen_salt('bf', 10)), now(),
      '', '', '', '', '', '{"provider":"email","providers":["email"]}'::jsonb,
      jsonb_build_object('full_name', p_full_name, 'username', lower(trim(p_username)), 'role', p_role), now(), now());
  end if;

  insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
  values (p_user_id::text, p_user_id,
    jsonb_build_object('sub', p_user_id::text, 'email', coalesce(nullif(trim(p_email), ''), p_user_id::text || '@internal.pos'),
      'email_verified', false, 'phone_verified', false), 'email', now(), now())
  on conflict (provider_id, provider) do update set
    user_id = excluded.user_id, identity_data = excluded.identity_data, updated_at = now();

  insert into public.profiles (id, full_name, username, auth_email, role, branch_id, is_active, is_owner_admin,
    allowed_routes, invoice_prefix, deleted_at, updated_at)
  values (p_user_id, p_full_name, lower(trim(p_username)),
    coalesce(nullif(trim(p_email), ''), p_user_id::text || '@internal.pos'), p_role,
    case when p_role = 'admin' then null else p_branch_id end, p_is_active, p_is_owner_admin,
    p_allowed_routes,
    coalesce(nullif(trim(p_invoice_prefix), ''), case p_role when 'admin' then 'A' when 'manager' then 'M' when 'cashier' then 'C' else 'F' end),
    null, now())
  on conflict (id) do update set
    full_name=excluded.full_name, username=excluded.username, auth_email=excluded.auth_email,
    role=excluded.role, branch_id=excluded.branch_id, is_active=excluded.is_active,
    is_owner_admin=excluded.is_owner_admin, allowed_routes=excluded.allowed_routes,
    invoice_prefix=coalesce(excluded.invoice_prefix, public.profiles.invoice_prefix), deleted_at=null, updated_at=now()
  returning * into result;
  return result;
end;
$$;

revoke all on function public.provision_pos_user(uuid,text,text,text,text,text,uuid,boolean,boolean,jsonb,text) from public;
grant execute on function public.provision_pos_user(uuid,text,text,text,text,text,uuid,boolean,boolean,jsonb,text) to authenticated;

commit;
