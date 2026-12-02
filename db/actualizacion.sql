-- =====================================================================
--  Actualización de datos desde la web
--  Ejecutar después de db/schema.sql (idempotente)
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. STOCK (se guarda, aunque la matriz todavía no lo use)
-- ---------------------------------------------------------------------
create table if not exists stock (
    id            bigserial primary key,
    material      text not null,
    centro        text,
    almacen       text,
    lote          text,
    libre         numeric(14,2),
    valor         numeric(14,2),
    actualizado_en timestamptz not null default now()
);

alter table stock enable row level security;
drop policy if exists lectura_publica on stock;
create policy lectura_publica on stock for select to anon, authenticated using (true);
grant select on stock to anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. Clave de carga (barrera simple para la función de actualización)
-- ---------------------------------------------------------------------
create table if not exists config (
    clave text primary key,
    valor text not null
);
alter table config enable row level security;
grant select on config to anon, authenticated;

insert into config (clave, valor)
values ('clave_carga', 'epp-paramonga-2026')
on conflict (clave) do nothing;

-- ---------------------------------------------------------------------
-- 3. Vida útil -> fracción que se espera reponer en 6 meses
-- ---------------------------------------------------------------------
create or replace function tasa_reposicion(descripcion text) returns numeric
language sql immutable as $$
    select case
        when upper(descripcion) ~ '(CASCO|ARNES|BARBIQUEJO|SUSPENSION)' then 0.25
        when upper(descripcion) ~ 'RESPIR'
             and upper(descripcion) !~ '(FILTRO|CARTUCHO|MASCARILLA|PREFILTRO)' then 0.25
        when upper(descripcion) ~ '(LENTE|ANTEOJO|GAFAS|CARE|OREJERA|BOTA|ZAPATO|ESCARPIN|MANDIL|CAPUCHA|CASACA|MANGA|CHALECO)' then 0.50
        else 1.00
    end
$$;

-- ---------------------------------------------------------------------
-- 4. Recalcular la matriz base (respeta las celdas editadas a mano)
-- ---------------------------------------------------------------------
create or replace function recalcular_matriz() returns integer
language plpgsql security definer as $$
declare
    n integer;
begin
    delete from matriz_estandar where origen = 'auto';

    with tot as (
        select pl.id as plaza_id, count(distinct co.dni)::numeric as n
        from consumo co
        join personas pe on pe.dni = co.dni
        join plazas pl   on pl.puesto_id = pe.puesto_id
                        and pl.ceco = coalesce(pe.ceco, 'SIN-CECO')
        where co.estado = 'ok'
        group by 1
    ),
    uso as (
        select pl.id as plaza_id, co.material,
               count(distinct co.dni) as nc, sum(co.cantidad) as qty,
               min(co.id) as primero
        from consumo co
        join personas pe on pe.dni = co.dni
        join plazas pl   on pl.puesto_id = pe.puesto_id
                        and pl.ceco = coalesce(pe.ceco, 'SIN-CECO')
        where co.estado = 'ok'
        group by 1, 2
    ),
    rank as (
        select u.*, e.familia_id, e.descripcion, e.solo_soldadura,
               row_number() over (partition by u.plaza_id, e.familia_id
                                  order by u.nc desc, u.qty desc, u.primero) as rn
        from uso u
        join epp e on e.material = u.material
    ),
    base as (
        select r.*, t.n as total, f.codigo as familia, pu.nombre as puesto
        from rank r
        join tot t on t.plaza_id = r.plaza_id
        join plazas pl on pl.id = r.plaza_id
        join puestos pu on pu.id = pl.puesto_id
        join familias f on f.id = r.familia_id
        where r.rn = 1
    )
    insert into matriz_estandar (plaza_id, epp_id, familia_id, cantidad,
                                 reposiciones_anio, requerido, cobertura_pct, origen)
    select b.plaza_id, b.material, b.familia_id, 1,
           case tasa_reposicion(b.descripcion)
                when 0.25 then 0.5
                when 0.50 then 1.0
                else 12.0
           end,
           true,
           round(100.0 * b.nc / nullif(b.total, 0), 1),
           'auto'
    from base b
    where (b.solo_soldadura = false
           or b.puesto ilike any (array['%SOLDADOR%', '%CALDERERO%', '%HERRERO%', '%MANIOBRISTA%']))
      and (b.familia = 'LENTE'
           or b.solo_soldadura
           or b.nc >= greatest(1, round(0.6 * b.total * tasa_reposicion(b.descripcion))))
    on conflict (plaza_id, epp_id) do nothing;

    get diagnostics n = row_count;
    return n;
end $$;

-- ---------------------------------------------------------------------
-- 5. Carga incremental por los apartados presentes en el payload
-- ---------------------------------------------------------------------
create or replace function public.cargar_incremental(p jsonb, p_clave text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_hoy date := (now() at time zone 'America/Lima')::date;
    v_ultimo date;
    v_consumo int := 0;
    v_total_consumo int := jsonb_array_length(coalesce(p->'consumo', '[]'::jsonb));
    v_corregir boolean := coalesce((p->>'corregir_consumo')::boolean, false);
    v_omitido int := 0;
    v_precios int := 0;
    v_personas int := 0;
    v_plazas int := 0;
    v_epps int := 0;
    v_stock jsonb;
    v_faltante text;
begin
    if p_clave is null or p_clave is distinct from (select valor from config where clave = 'clave_carga') then
        raise exception 'Clave de carga incorrecta';
    end if;
    perform pg_advisory_xact_lock(8412, 1010);

    insert into gerencias (nombre)
    select distinct x.nombre from jsonb_to_recordset(p->'gerencias') as x(nombre text)
    on conflict (nombre) do nothing;

    insert into secciones (nombre, gerencia_id)
    select distinct on (x.nombre) x.nombre, g.id
    from jsonb_to_recordset(p->'secciones') as x(nombre text, gerencia text)
    join gerencias g on g.nombre = x.gerencia
    order by x.nombre, g.id
    on conflict (nombre) do update set gerencia_id = excluded.gerencia_id;

    insert into centros_costo (codigo, descripcion, seccion_id)
    select distinct on (x.codigo) x.codigo, x.descripcion, s.id
    from jsonb_to_recordset(p->'cecos') as x(codigo text, descripcion text, seccion text)
    left join secciones s on s.nombre = x.seccion
    order by x.codigo, s.id nulls last, x.descripcion
    on conflict (codigo) do update set
        descripcion = coalesce(nullif(excluded.descripcion, ''), centros_costo.descripcion),
        seccion_id = coalesce(excluded.seccion_id, centros_costo.seccion_id);

    insert into puestos (nombre)
    select distinct x.nombre from jsonb_to_recordset(p->'puestos') as x(nombre text)
    on conflict (nombre) do nothing;

    insert into plazas (puesto_id, ceco)
    select distinct pu.id, x.ceco
    from jsonb_to_recordset(p->'plazas') as x(puesto text, ceco text)
    join puestos pu on pu.nombre = x.puesto
    on conflict (puesto_id, ceco) do nothing;
    get diagnostics v_plazas = row_count;

    insert into epp (material, descripcion, familia_id, unidad, factor, solo_soldadura)
    select x.material, x.descripcion, f.id, coalesce(x.unidad, 'UN'),
           coalesce(x.factor, 1), coalesce(x.solo_soldadura, false)
    from jsonb_to_recordset(p->'epp') as x(material text, descripcion text, familia text,
                                           unidad text, factor numeric, solo_soldadura boolean)
    join familias f on f.codigo = x.familia
    where not exists (select 1 from epp_descartado d where d.material = x.material)
    on conflict (material) do nothing;
    get diagnostics v_epps = row_count;

    insert into precios (material, precio, vigente_desde, fuente)
    select x.material, x.precio, v_hoy, coalesce(x.fuente, 'SAP')
    from jsonb_to_recordset(p->'precios') as x(material text, precio numeric, fuente text, provisional boolean)
    join epp e on e.material = x.material and e.activo
    where not exists (select 1 from epp_descartado d where d.material = x.material)
      and (not coalesce(x.provisional, false)
           or not exists (select 1 from precios pr where pr.material = x.material))
      and x.precio is distinct from (
          select pr.precio from precios pr
          where pr.material = x.material and pr.vigente_desde <= v_hoy
          order by pr.vigente_desde desc limit 1
      )
    on conflict (material, vigente_desde) do update set
        precio = excluded.precio, fuente = excluded.fuente;
    get diagnostics v_precios = row_count;

    insert into personas (dni, nombre, puesto_id, ceco, fuente)
    select x.dni, x.nombre, pu.id, x.ceco, x.fuente
    from jsonb_to_recordset(p->'personas') as x(dni text, nombre text, puesto text, ceco text, fuente text)
    join puestos pu on pu.nombre = x.puesto
    on conflict (dni) do update set
        nombre = excluded.nombre, puesto_id = excluded.puesto_id,
        ceco = excluded.ceco, fuente = excluded.fuente
    where personas.fuente <> 'MANUAL'
      and (personas.fuente <> 'MAE' or excluded.fuente = 'MAE');
    get diagnostics v_personas = row_count;

    if v_total_consumo > 0 then
        select max(fecha) into v_ultimo from consumo;

        select x.material into v_faltante
        from jsonb_to_recordset(p->'consumo') as x(fecha date, material text)
        where (v_corregir or v_ultimo is null or x.fecha > v_ultimo)
          and not exists (select 1 from epp e where e.material = x.material)
          and not exists (select 1 from epp_descartado d where d.material = x.material)
        limit 1;
        if found then
            raise exception 'El material % no existe en Cat?logo. Reg?stralo o incluye su Excel de costos.', v_faltante;
        end if;

        select count(*) into v_omitido
        from jsonb_to_recordset(p->'consumo') as x(fecha date, material text)
        where (not v_corregir and x.fecha <= v_ultimo)
           or not exists (select 1 from epp e where e.material = x.material);

        create temporary table carga_consumo_grupos on commit drop as
        with entrada as (
            select x.fecha, x.material, x.cantidad, coalesce(nullif(x.unidad, ''), e.unidad) as unidad,
                   coalesce(nullif(trim(x.dni), ''), nombre.dni) as dni,
                   nullif(trim(x.ref_texto), '') as ref_texto
            from jsonb_to_recordset(p->'consumo') as x(fecha date, material text, cantidad numeric,
                                                       unidad text, dni text, ref_texto text)
            join epp e on e.material = x.material
            left join lateral (
                select min(pe.dni::text) as dni
                from personas pe
                where nullif(trim(x.dni), '') is null
                  and upper(trim(pe.nombre)) = upper(trim(x.ref_texto))
                having count(*) = 1
            ) nombre on true
            where v_corregir or v_ultimo is null or x.fecha > v_ultimo
        )
        select fecha, material, sum(cantidad) as cantidad, unidad,
               max(dni) as dni, max(ref_texto) as ref_texto
        from entrada
        group by fecha, material, unidad, dni, case when dni is null then ref_texto end;

        if v_corregir then
            delete from consumo c
            using pg_temp.carga_consumo_grupos x
            where c.fecha = x.fecha and c.material = x.material and c.unidad = x.unidad
              and (
                (x.dni is not null and c.dni = x.dni::char(8))
                or (c.dni is null and x.ref_texto is not null
                    and upper(trim(c.ref_texto)) = upper(x.ref_texto))
                or (x.dni is null and nullif(trim(c.ref_texto), '') is not distinct from x.ref_texto
                    and (x.ref_texto is not null or c.dni is null))
              );
        end if;

        insert into consumo (fecha, material, cantidad, unidad, dni, ref_texto, estado)
        select x.fecha, x.material, x.cantidad, x.unidad, x.dni, x.ref_texto,
               case when x.dni is null then 'sin_dni'
                    when pe.dni is null then 'dni_huerfano' else 'ok' end
        from pg_temp.carga_consumo_grupos x
        left join personas pe on pe.dni = x.dni::char(8);
        get diagnostics v_consumo = row_count;
    end if;

    if jsonb_array_length(coalesce(p->'stock', '[]'::jsonb)) > 0 then
        v_stock := public.cargar_stock(jsonb_build_object(
            'fecha_corte', coalesce((p->>'fecha_corte_stock')::date, v_hoy),
            'corte_completo', coalesce((p->>'stock_completo')::boolean, false),
            'stock', p->'stock'), p_clave);
    end if;

    return jsonb_build_object(
        'personas', v_personas, 'plazas', v_plazas, 'epps', v_epps, 'precios', v_precios,
        'consumo', v_consumo, 'consumo_omitido', v_omitido,
        'corte_consumo_anterior', v_ultimo, 'stock', v_stock
    );
end $$;

grant execute on function recalcular_matriz() to anon, authenticated;
revoke all on function public.cargar_incremental(jsonb, text) from public;
grant execute on function public.cargar_incremental(jsonb, text) to anon, authenticated;

-- El cliente antiguo dividia el consumo en lotes sin respetar el cierre del dia.
create or replace function public.cargar_todo(p jsonb, p_clave text) returns jsonb
language plpgsql set search_path = public as $$
begin
    raise exception 'Actualiza la pagina para usar la carga incremental.';
end $$;
