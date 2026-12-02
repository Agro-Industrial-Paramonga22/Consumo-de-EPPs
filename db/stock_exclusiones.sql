-- Migracion incremental sobre db/stock.sql. Conserva cortes y solicitudes existentes.
begin;

create table if not exists stock_exclusion (
    material   text primary key,
    descripcion text,
    excluido_en timestamptz not null default now()
);

alter table stock_exclusion enable row level security;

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

create or replace function public.cargar_stock(p jsonb, p_clave text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
    v_fecha date;
    v_item  jsonb;
    v_rows  int := 0;
    v_omitidas int := 0;
begin
    if p_clave is distinct from (select valor from config where clave = 'clave_carga') then
        raise exception 'Clave de carga inválida';
    end if;

    perform pg_advisory_xact_lock(8412, 1010);
    v_fecha := coalesce(nullif(p->>'fecha_corte','')::date, current_date);

    for v_item in select * from jsonb_array_elements(coalesce(p->'stock', '[]'::jsonb)) loop
        if exists (select 1 from stock_exclusion where material = trim(v_item->>'material'))
           or exists (select 1 from epp_descartado where material = trim(v_item->>'material')) then
            v_omitidas := v_omitidas + 1;
            continue;
        end if;
        if v_rows = 0 then
            delete from stock_corte where fecha_corte = v_fecha;
        end if;
        insert into stock_corte (fecha_corte, material, centro, almacen, lote, unidad, libre, valor)
        values (v_fecha, trim(v_item->>'material'),
                coalesce(v_item->>'centro',''), coalesce(v_item->>'almacen',''),
                coalesce(v_item->>'lote',''), v_item->>'unidad',
                coalesce((v_item->>'libre')::numeric,0), coalesce((v_item->>'valor')::numeric,0))
        on conflict (fecha_corte, material, centro, almacen, lote)
        do update set libre = excluded.libre, valor = excluded.valor, unidad = excluded.unidad;
        v_rows := v_rows + 1;
    end loop;

    return jsonb_build_object('fecha_corte', v_fecha, 'filas', v_rows, 'omitidas', v_omitidas);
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

commit;
