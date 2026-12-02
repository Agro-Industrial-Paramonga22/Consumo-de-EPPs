-- =====================================================================
--  MÓDULO STOCK — v3
--  Novedades: enteros hacia arriba, EPPs descartados, alta de EPPs nuevos.
--  Apartado independiente: no toca tablas ni vistas del resto del sistema.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. TABLAS
-- ---------------------------------------------------------------------

create table if not exists stock_corte (
    fecha_corte date not null,
    material    text not null,
    centro      text not null default '',
    almacen     text not null default '',
    lote        text not null default '',
    unidad      text,
    libre       numeric(14,2) not null default 0,
    valor       numeric(14,2) not null default 0,
    creado_en   timestamptz not null default now(),
    primary key (fecha_corte, material, centro, almacen, lote)
);
create index if not exists ix_stock_corte_mat on stock_corte (material, fecha_corte desc);
alter table stock_corte add column if not exists observado_en date;

create table if not exists stock_minimo (
    material       text primary key references epp(material) on delete cascade,
    minimo         numeric(12,2) not null check (minimo >= 0),
    actualizado_en timestamptz not null default now()
);

create table if not exists solicitud (
    id             bigserial primary key,
    fecha_creacion date not null default current_date,
    fecha_entrega  date,
    solicitante    text,
    corte_fecha    date,
    estado         text not null default 'creada'
                   check (estado in ('creada','recepcionada','anulada')),
    nota           text,
    creado_en      timestamptz not null default now()
);

create table if not exists solicitud_item (
    solicitud_id   bigint not null references solicitud(id) on delete cascade,
    material       text not null references epp(material) on delete cascade,
    cantidad       numeric(12,2) not null check (cantidad > 0),
    stock_al_pedir numeric(14,2) not null default 0,
    precio         numeric(12,4) not null default 0,
    primary key (solicitud_id, material)
);

-- Materiales que el usuario marcó como "no lo voy a usar".
-- Es la constancia: no se vuelven a proponer aunque aparezcan en el stock.
create table if not exists epp_descartado (
    material       text primary key,
    descripcion    text,
    motivo         text,
    descartado_en  timestamptz not null default now()
);

create table if not exists stock_exclusion (
    material   text primary key,
    descripcion text,
    excluido_en timestamptz not null default now()
);

alter table stock_exclusion enable row level security;

drop table if exists solpe cascade;

-- ---------------------------------------------------------------------
-- 2. PARÁMETROS
-- ---------------------------------------------------------------------
insert into config (clave, valor) values
    ('stock_cobertura_meses', '1.5'),
    ('stock_umbral_ambar',    '1.5'),
    ('stock_meses_promedio',  '12'),
    ('stock_solicitante',     'cchunga'),
    ('stock_centro',          '8412'),
    ('stock_almacen',         '1010'),
    ('stock_dias_entrega',    '8'),
    ('stock_num_nec',         'DSST')
on conflict (clave) do nothing;

-- ---------------------------------------------------------------------
-- 3. VISTAS
-- ---------------------------------------------------------------------

create or replace view vw_consumo_mensual as
select material,
       extract(year  from fecha)::int as anio,
       extract(month from fecha)::int as mes,
       sum(cantidad)                  as cantidad
from consumo
group by 1, 2, 3;

drop view if exists vw_stock_control;
drop view if exists vw_solicitud_estado;

-- Control de stock. Los números se redondean siempre hacia arriba
-- (no se piden 38,63 guantes: se piden 39).
create or replace view vw_stock_control as
with par as (
    select
        coalesce((select valor::numeric from config where clave = 'stock_cobertura_meses'), 1.5) as cob,
        coalesce((select valor::numeric from config where clave = 'stock_umbral_ambar'),    1.5) as umb,
        coalesce((select valor::numeric from config where clave = 'stock_meses_promedio'), 12)  as meses
),
corte as (select max(fecha_corte) as f from stock_corte),
stock_hoy as (
    select s.material, sum(s.libre) as stock, sum(s.valor) as valor_stock
    from stock_corte s, corte c
    where s.fecha_corte = c.f
    group by s.material
),
ventana as (
    select date_trunc('month', current_date) - ((select meses from par) * interval '1 month') as desde,
           date_trunc('month', current_date)                                                  as hasta
),
consumo_per as (
    select c.material, sum(c.cantidad) as cant
    from consumo c, ventana v
    where c.fecha >= v.desde and c.fecha < v.hasta
    group by c.material
),
consumo_anio as (
    select material,
           sum(cantidad) filter (where extract(year from fecha) = 2025) as c2025,
           sum(cantidad) filter (where extract(year from fecha) = 2026) as c2026
    from consumo
    group by material
),
transito as (
    select si.material, sum(si.cantidad) as cantidad
    from solicitud_item si
    join solicitud s on s.id = si.solicitud_id
    where s.estado = 'creada'
    group by si.material
),
precio as (
    select distinct on (material) material, precio, vigente_desde
    from precios
    where vigente_desde <= current_date
    order by material, vigente_desde desc
),
base as (
    select
        e.material, e.descripcion, f.nombre as familia, f.orden as familia_orden, e.unidad,
        coalesce(p.precio, 0) as costo_unitario,
        coalesce(st.stock, 0) as stock_actual,
        coalesce(cp.cant, 0)  as consumo_periodo,
        coalesce(ca.c2025, 0) as consumo_2025,
        coalesce(ca.c2026, 0) as consumo_2026,
        ceil(coalesce(cp.cant, 0) / nullif((select meses from par), 0))                        as consumo_prom,
        ceil(coalesce(cp.cant, 0) / nullif((select meses from par), 0) * (select cob from par)) as minimo_auto,
        sm.minimo as minimo_manual,
        (sm.material is not null) as manual,
        coalesce(tr.cantidad, 0)  as en_transito,
        (select f from corte)     as fecha_corte
    from epp e
    left join familias f      on f.id = e.familia_id
    left join precio p        on p.material = e.material
    left join stock_hoy st    on st.material = e.material
    left join consumo_per cp  on cp.material = e.material
    left join consumo_anio ca on ca.material = e.material
    left join transito tr     on tr.material = e.material
    left join stock_minimo sm on sm.material = e.material
    where e.activo
      and not exists (select 1 from epp_descartado d where d.material = e.material)
      and not exists (select 1 from stock_exclusion x where x.material = e.material)
),
con_minimo as (
    select b.*, ceil(coalesce(b.minimo_manual, b.minimo_auto)) as minimo
    from base b
)
select
    material, descripcion, familia, familia_orden, unidad,
    costo_unitario, stock_actual,
    consumo_2025, consumo_2026, consumo_periodo, consumo_prom,
    minimo, minimo_auto, minimo_manual, manual,
    en_transito, fecha_corte,
    ceil(greatest(0, minimo - stock_actual - en_transito))                     as a_solicitar,
    ceil(greatest(0, minimo - stock_actual - en_transito)) * costo_unitario   as monto_solicitar,
    case
        when fecha_corte is null then 'sin_corte'
        when minimo = 0           then 'sin_consumo'
        when en_transito > 0 and stock_actual < minimo then 'transito'
        when stock_actual >= minimo * (select umb from par) then 'verde'
        when stock_actual >= minimo then 'ambar'
        else 'rojo'
    end as estado
from con_minimo;

create or replace view vw_solicitud_estado as
select si.solicitud_id, si.material, si.cantidad, si.stock_al_pedir, si.precio,
       s.fecha_creacion, s.fecha_entrega, s.estado, s.solicitante,
       coalesce(st.stock, 0)    as stock_actual,
       coalesce(cp.cantidad, 0) as consumo_periodo,
       round(coalesce(st.stock, 0) - si.stock_al_pedir + coalesce(cp.cantidad, 0) - si.cantidad, 2) as diferencia,
       round(si.stock_al_pedir - coalesce(cp.cantidad, 0) + si.cantidad, 2) as stock_esperado,
       corte.f as fecha_stock,
       (corte.f > coalesce(s.corte_fecha, s.fecha_creacion)
          and coalesce(st.observado_en, corte.f) = corte.f) as cotejable
from solicitud_item si
join solicitud s on s.id = si.solicitud_id
cross join lateral (select max(fecha_corte) as f from stock_corte) corte
left join lateral (
    select sum(libre) as stock, min(coalesce(observado_en, fecha_corte)) as observado_en
    from stock_corte
    where material = si.material
      and fecha_corte = corte.f
) st on true
left join lateral (
    select sum(cantidad) as cantidad from consumo
    where material = si.material
      and fecha > coalesce(s.corte_fecha, s.fecha_creacion)
      and fecha <= corte.f
) cp on true;

-- Materiales del último corte que no están en el catálogo
-- (excluye los que ya se descartaron a mano).
create or replace view vw_epp_sin_catalogo as
with ult as (
    select material, sum(libre) as libre, max(unidad) as unidad
    from stock_corte
    where fecha_corte = (select max(fecha_corte) from stock_corte)
    group by material
)
select u.material, u.unidad, u.libre,
       (d.material is not null) as estaba_descartado,
       d.descripcion as descripcion_previa
from ult u
left join epp_descartado d on d.material = u.material
where d.material is null
  and not exists (select 1 from stock_exclusion x where x.material = u.material)
  and not exists (select 1 from epp e where e.material = u.material);

-- ---------------------------------------------------------------------
-- 4. SEGURIDAD
-- ---------------------------------------------------------------------
alter table stock_corte     enable row level security;
alter table stock_minimo    enable row level security;
alter table solicitud       enable row level security;
alter table solicitud_item  enable row level security;
alter table epp_descartado  enable row level security;

do $$
declare t text;
begin
  foreach t in array array['stock_corte','stock_minimo','solicitud','solicitud_item','epp_descartado'] loop
    execute format('drop policy if exists lectura_publica on %I', t);
    execute format('create policy lectura_publica on %I for select to anon, authenticated using (true)', t);
  end loop;
end $$;

grant select on stock_corte, stock_minimo, solicitud, solicitud_item, epp_descartado to anon, authenticated;
grant select on vw_stock_control, vw_consumo_mensual, vw_solicitud_estado, vw_epp_sin_catalogo to anon, authenticated;

-- ---------------------------------------------------------------------
-- 5. FUNCIONES
-- ---------------------------------------------------------------------

create or replace function public.cargar_stock(p jsonb, p_clave text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
    v_fecha date;
    v_previo date;
    v_completo boolean := coalesce((p->>'corte_completo')::boolean, false);
    v_item  jsonb;
    v_rows  int := 0;
    v_omitidas int := 0;
    v_conservadas int := 0;
begin
    if p_clave is distinct from (select valor from config where clave = 'clave_carga') then
        raise exception 'Clave de carga inválida';
    end if;

    perform pg_advisory_xact_lock(8412, 1010);
    v_fecha := coalesce(nullif(p->>'fecha_corte','')::date, (now() at time zone 'America/Lima')::date);
    select max(fecha_corte) into v_previo from stock_corte where fecha_corte < v_fecha;

    for v_item in select * from jsonb_array_elements(coalesce(p->'stock', '[]'::jsonb)) loop
        if exists (select 1 from stock_exclusion where material = trim(v_item->>'material'))
           or exists (select 1 from epp_descartado where material = trim(v_item->>'material')) then
            v_omitidas := v_omitidas + 1;
            continue;
        end if;
        if v_rows = 0 and v_completo then
            delete from stock_corte where fecha_corte = v_fecha;
        elsif v_rows = 0 and not exists (select 1 from stock_corte where fecha_corte = v_fecha) then
            insert into stock_corte (fecha_corte, material, centro, almacen, lote, unidad, libre, valor, observado_en)
            select v_fecha, s.material, s.centro, s.almacen, s.lote, s.unidad, s.libre, s.valor,
                   coalesce(s.observado_en, s.fecha_corte)
            from stock_corte s
            where s.fecha_corte = v_previo
              and not exists (select 1 from stock_exclusion x where x.material = s.material)
              and not exists (select 1 from epp_descartado d where d.material = s.material);
        end if;
        insert into stock_corte (fecha_corte, material, centro, almacen, lote, unidad, libre, valor, observado_en)
        values (v_fecha, trim(v_item->>'material'),
                coalesce(v_item->>'centro',''), coalesce(v_item->>'almacen',''),
                coalesce(v_item->>'lote',''), v_item->>'unidad',
                coalesce((v_item->>'libre')::numeric,0), coalesce((v_item->>'valor')::numeric,0), v_fecha)
        on conflict (fecha_corte, material, centro, almacen, lote)
        do update set libre = excluded.libre, valor = excluded.valor,
                      unidad = coalesce(nullif(excluded.unidad, ''), stock_corte.unidad),
                      observado_en = excluded.observado_en;
        v_rows := v_rows + 1;
    end loop;

    if v_rows > 0 then
        select count(*) into v_conservadas from stock_corte
        where fecha_corte = v_fecha and observado_en < v_fecha;
    end if;
    return jsonb_build_object('fecha_corte', v_fecha, 'filas', v_rows,
                              'omitidas', v_omitidas, 'conservadas', v_conservadas);
end $$;

create or replace function public.excluir_material_stock(p_material text, p_clave text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_material text := nullif(trim(p_material), '');
begin
    if p_clave is null or p_clave is distinct from (select valor from config where clave = 'clave_carga') then
        raise exception 'Clave de carga inválida';
    end if;
    if v_material is null then
        raise exception 'Código de material requerido';
    end if;

    perform pg_advisory_xact_lock(8412, 1010);
    perform public.descartar_epp(v_material, p_clave);
    update epp_descartado set motivo = 'eliminado desde Stock'
    where material = v_material and motivo = 'eliminado desde el catálogo';
    return jsonb_build_object('material', v_material, 'excluido', true);
end $$;

revoke all on function public.excluir_material_stock(text, text) from public;
grant execute on function public.excluir_material_stock(text, text) to anon, authenticated;

create or replace function public.guardar_stock_minimo(p_material text, p_minimo numeric, p_clave text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
begin
    if p_clave is distinct from (select valor from config where clave = 'clave_carga') then
        raise exception 'Clave de carga inválida';
    end if;
    if p_minimo is null then
        delete from stock_minimo where material = p_material;
    else
        insert into stock_minimo (material, minimo, actualizado_en)
        values (p_material, p_minimo, now())
        on conflict (material) do update set minimo = excluded.minimo, actualizado_en = now();
    end if;
    return jsonb_build_object('material', p_material, 'minimo', p_minimo);
end $$;

create or replace function public.crear_solicitud(p jsonb, p_clave text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
    v_id bigint;
    v_item jsonb;
    v_corte date;
begin
    if p_clave is distinct from (select valor from config where clave = 'clave_carga') then
        raise exception 'Clave de carga inválida';
    end if;

    perform pg_advisory_xact_lock(8412, 1010);
    select max(fecha_corte) into v_corte from stock_corte;

    insert into solicitud (fecha_creacion, fecha_entrega, solicitante, corte_fecha, estado, nota)
    values (current_date,
            coalesce(nullif(p->>'fecha_entrega','')::date, current_date + 8),
            coalesce(p->>'solicitante', (select valor from config where clave = 'stock_solicitante')),
            v_corte, 'creada', p->>'nota')
    returning id into v_id;

    for v_item in select * from jsonb_array_elements(coalesce(p->'items','[]'::jsonb)) loop
        if exists (select 1 from stock_exclusion where material = v_item->>'material')
           or exists (select 1 from epp_descartado where material = v_item->>'material') then
            raise exception 'El material % está dado de baja. Retíralo del carrito.', v_item->>'material';
        end if;
        insert into solicitud_item (solicitud_id, material, cantidad, stock_al_pedir, precio)
        values (v_id, v_item->>'material',
                (v_item->>'cantidad')::numeric,
                coalesce((v_item->>'stock_al_pedir')::numeric, 0),
                coalesce((v_item->>'precio')::numeric, 0));
    end loop;

    return jsonb_build_object('id', v_id, 'items', jsonb_array_length(coalesce(p->'items','[]'::jsonb)));
end $$;

create or replace function public.estado_solicitud(p_id bigint, p_estado text, p_clave text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
begin
    if p_clave is distinct from (select valor from config where clave = 'clave_carga') then
        raise exception 'Clave de carga inválida';
    end if;
    if p_estado not in ('creada','recepcionada','anulada') then
        raise exception 'Estado inválido: %', p_estado;
    end if;
    update solicitud set estado = p_estado where id = p_id;
    return jsonb_build_object('id', p_id, 'estado', p_estado);
end $$;

-- Marca un EPP como descartado: sale del catálogo, de stock y no se vuelve a proponer.
create or replace function public.descartar_epp(p_material text, p_clave text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_desc text;
begin
    if p_clave is distinct from (select valor from config where clave = 'clave_carga') then
        raise exception 'Clave de carga inválida';
    end if;

    select descripcion into v_desc from epp where material = p_material;

    update epp set activo = false where material = p_material;

    insert into epp_descartado (material, descripcion, motivo)
    values (p_material, v_desc, 'eliminado desde el catálogo')
    on conflict (material) do update set descripcion = coalesce(excluded.descripcion, epp_descartado.descripcion);

    return jsonb_build_object('material', p_material, 'descartado', true);
end $$;

-- Alta de los EPPs nuevos que el usuario aceptó (y descarte de los que rechazó).
create or replace function public.registrar_epps_nuevos(p jsonb, p_clave text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
    v_item jsonb;
    v_agregados int := 0;
    v_descartados int := 0;
begin
    if p_clave is distinct from (select valor from config where clave = 'clave_carga') then
        raise exception 'Clave de carga inválida';
    end if;

    for v_item in select * from jsonb_array_elements(coalesce(p->'agregar','[]'::jsonb)) loop
        insert into epp (material, descripcion, familia_id, unidad, factor, activo)
        values (v_item->>'material',
                coalesce(nullif(v_item->>'descripcion',''), v_item->>'material'),
                10,
                coalesce(nullif(v_item->>'unidad',''), 'UN'),
                1, true)
        on conflict (material) do update set
            activo = true,
            descripcion = coalesce(nullif(excluded.descripcion, excluded.material), epp.descripcion),
            unidad = coalesce(nullif(excluded.unidad,''), epp.unidad);

        insert into precios (material, precio, vigente_desde, moneda, fuente)
        values (v_item->>'material', 0, current_date, 'PEN', 'ALTA STOCK')
        on conflict (material, vigente_desde) do nothing;

        delete from epp_descartado where material = v_item->>'material';
        v_agregados := v_agregados + 1;
    end loop;

    for v_item in select * from jsonb_array_elements(coalesce(p->'descartar','[]'::jsonb)) loop
        insert into epp_descartado (material, motivo)
        values (v_item #>> '{}', 'rechazado en alta')
        on conflict (material) do nothing;
        v_descartados := v_descartados + 1;
    end loop;

    return jsonb_build_object('agregados', v_agregados, 'descartados', v_descartados);
end $$;

grant execute on function public.cargar_stock(jsonb, text)                 to anon, authenticated;
grant execute on function public.guardar_stock_minimo(text, numeric, text) to anon, authenticated;
grant execute on function public.crear_solicitud(jsonb, text)              to anon, authenticated;
grant execute on function public.estado_solicitud(bigint, text, text)      to anon, authenticated;
grant execute on function public.descartar_epp(text, text)                 to anon, authenticated;
grant execute on function public.registrar_epps_nuevos(jsonb, text)        to anon, authenticated;
