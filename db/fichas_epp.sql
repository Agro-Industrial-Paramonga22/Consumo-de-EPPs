-- Ejecutar en Supabase después de instalar el catálogo y la configuración de carga.
begin;

-- El código SAP vincula las fichas al catálogo incluso si una importación
-- completa vacía y reconstruye la tabla epp.
create table if not exists public.fichas_epp (
    id uuid primary key default gen_random_uuid(),
    material text not null,
    nombre text not null check (char_length(btrim(nombre)) between 1 and 255),
    subida_en timestamptz not null default now(),
    pdf bytea not null check (
        octet_length(pdf) between 5 and 10485760
        and substring(pdf from 1 for 5) = decode('255044462d', 'hex')
    )
);

create index if not exists ix_fichas_epp_material_fecha
    on public.fichas_epp (material, subida_en desc, id desc);

alter table public.fichas_epp enable row level security;
revoke all on public.fichas_epp from public, anon, authenticated;

create or replace function public.listar_fichas_epp(p_material text)
returns jsonb
language sql stable security definer set search_path = ''
as $$
    select coalesce(jsonb_agg(to_jsonb(ficha) order by ficha.subida_en desc, ficha.id desc), '[]'::jsonb)
    from (
        select id, nombre, subida_en
        from public.fichas_epp
        where material = p_material
    ) ficha;
$$;

create or replace function public.leer_ficha_epp(p_material text, p_id uuid)
returns text
language sql stable security definer set search_path = ''
as $$
    select encode(pdf, 'base64')
    from public.fichas_epp
    where material = p_material and id = p_id;
$$;

create or replace function public.agregar_ficha_epp(
    p_material text, p_nombre text, p_pdf text, p_clave text
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
    v_id uuid;
begin
    if p_clave is null or p_clave is distinct from
        (select valor from public.config where clave = 'clave_carga') then
        raise exception 'Clave de carga inválida';
    end if;

    if p_pdf is null or length(p_pdf) > 13981016 then
        raise exception 'El PDF debe pesar como máximo 10 MB';
    end if;

    insert into public.fichas_epp (material, nombre, pdf)
    select material, btrim(p_nombre), decode(p_pdf, 'base64')
    from public.epp
    where material = p_material and activo
    returning id into v_id;

    if v_id is null then
        raise exception 'El EPP no está activo en el catálogo';
    end if;
    return v_id;
end;
$$;

create or replace function public.eliminar_ficha_epp(
    p_material text, p_id uuid, p_clave text
)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
    if p_clave is null or p_clave is distinct from
        (select valor from public.config where clave = 'clave_carga') then
        raise exception 'Clave de carga inválida';
    end if;

    delete from public.fichas_epp where material = p_material and id = p_id;
    return found;
end;
$$;

revoke all on function public.listar_fichas_epp(text),
    public.leer_ficha_epp(text, uuid), public.agregar_ficha_epp(text, text, text, text),
    public.eliminar_ficha_epp(text, uuid, text) from public;
grant execute on function public.listar_fichas_epp(text),
    public.leer_ficha_epp(text, uuid), public.agregar_ficha_epp(text, text, text, text),
    public.eliminar_ficha_epp(text, uuid, text) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
