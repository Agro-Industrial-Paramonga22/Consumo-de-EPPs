-- =====================================================================
--  MÓDULO STOCK — apartado nuevo, independiente del resto del sistema.
--  No modifica ninguna tabla ni vista existente.
--
--  Regla de reposición (configurable):
--    mínimo = consumo promedio mensual × stock_cobertura_meses  (1.5 = 1 mes + 15 días)
--    a solicitar = mínimo − stock actual − en tránsito
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. TABLAS
-- ---------------------------------------------------------------------

-- Foto diaria del stock (una fila por material / centro / almacén / lote).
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

-- Mínimo editado a mano. Si no hay fila, el mínimo es automático.
create table if not exists stock_minimo (
    material       text primary key references epp(material) on delete cascade,
    minimo         numeric(12,2) not null check (minimo >= 0),
    actualizado_en timestamptz not null default now()
);

-- Solpes emitidas: es lo que descuenta el "en tránsito".
create table if not exists solpe (
    id       bigserial primary key,
    material text not null references epp(material) on delete cascade,
    cantidad numeric(12,2) not null check (cantidad > 0),
    fecha    date not null default current_date,
    estado   text not null default 'emitida'
             check (estado in ('emitida','recibida','anulada')),
    nota     text,
    creado_en timestamptz not null default now()
);

create index if not exists ix_solpe_mat on solpe (material, estado);

-- Parámetros del módulo (se pueden editar sin tocar código).
insert into config (clave, valor) values
    ('stock_cobertura_meses', '1.5'),
    ('stock_umbral_ambar',    '1.5'),
    ('stock_meses_promedio',  '12')
on conflict (clave) do nothing;

-- ---------------------------------------------------------------------
-- 2. VISTA DE CONTROL — una fila por EPP
-- ---------------------------------------------------------------------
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
transito as (
    select material, sum(cantidad) as cantidad
    from solpe where estado = 'emitida'
    group by material
),
precio as (
    select distinct on (material) material, precio, vigente_desde
    from precios
    where vigente_desde <= current_date
    order by material, vigente_desde desc
),
base as (
    select
        e.material,
        e.descripcion,
        f.nombre as familia,
        f.orden  as familia_orden,
        e.unidad,
        coalesce(p.precio, 0)              as costo_unitario,
        coalesce(st.stock, 0)              as stock_actual,
        coalesce(cp.cant, 0)               as consumo_periodo,
        round(coalesce(cp.cant, 0) / nullif((select meses from par), 0), 2) as consumo_prom,
        round(coalesce(cp.cant, 0) / nullif((select meses from par), 0) * (select cob from par), 2) as minimo_auto,
        coalesce(sm.minimo,
                 round(coalesce(cp.cant, 0) / nullif((select meses from par), 0) * (select cob from par), 2)) as minimo,
        (sm.material is not null)          as manual,
        coalesce(tr.cantidad, 0)           as en_transito,
        (select f from corte)              as fecha_corte
    from epp e
    left join familias f      on f.id = e.familia_id
    left join precio p        on p.material = e.material
    left join stock_hoy st    on st.material = e.material
    left join consumo_per cp  on cp.material = e.material
    left join transito tr     on tr.material = e.material
    left join stock_minimo sm on sm.material = e.material
    where e.activo
)
select
    b.material,
    b.descripcion,
    b.familia,
    b.familia_orden,
    b.unidad,
    b.costo_unitario,
    b.stock_actual,
    b.consumo_periodo,
    b.consumo_prom,
    b.minimo,
    b.minimo_auto,
    b.manual,
    b.en_transito,
    b.fecha_corte,
    round(greatest(0, b.minimo - b.stock_actual - b.en_transito), 2)                       as a_solicitar,
    round(greatest(0, b.minimo - b.stock_actual - b.en_transito) * b.costo_unitario, 2)    as monto_solicitar,
    case when b.consumo_prom > 0
         then round(b.stock_actual / b.consumo_prom, 2) else null end                       as cobertura_meses,
    case
        when b.fecha_corte is null then 'sin_corte'
        when b.minimo = 0           then 'sin_consumo'
        when b.en_transito > 0 and b.stock_actual < b.minimo then 'transito'
        when b.stock_actual >= b.minimo * (select umb from par) then 'verde'
        when b.stock_actual >= b.minimo then 'ambar'
        else 'rojo'
    end as estado
from base b;

-- ---------------------------------------------------------------------
-- 3. SEGURIDAD
-- ---------------------------------------------------------------------
alter table stock_corte  enable row level security;
alter table stock_minimo enable row level security;
alter table solpe        enable row level security;

drop policy if exists lectura_publica on stock_corte;
create policy lectura_publica on stock_corte  for select to anon, authenticated using (true);

drop policy if exists lectura_publica on stock_minimo;
create policy lectura_publica on stock_minimo for select to anon, authenticated using (true);

drop policy if exists lectura_publica on solpe;
create policy lectura_publica on solpe        for select to anon, authenticated using (true);

grant select on stock_corte, stock_minimo, solpe to anon, authenticated;
grant select on vw_stock_control to anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. FUNCIONES (escritura controlada por la clave de carga)
-- ---------------------------------------------------------------------

-- Carga idempotente: reemplaza el corte del día indicado.
create or replace function public.cargar_stock(p jsonb, p_clave text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_fecha date;
    v_item  jsonb;
    v_rows  int := 0;
begin
    if p_clave is distinct from (select valor from config where clave = 'clave_carga') then
        raise exception 'Clave de carga inválida';
    end if;

    v_fecha := coalesce(nullif(p->>'fecha_corte','')::date, current_date);

    delete from stock_corte where fecha_corte = v_fecha;

    for v_item in select * from jsonb_array_elements(coalesce(p->'stock', '[]'::jsonb)) loop
        insert into stock_corte (fecha_corte, material, centro, almacen, lote, unidad, libre, valor)
        values (
            v_fecha,
            trim(v_item->>'material'),
            coalesce(v_item->>'centro', ''),
            coalesce(v_item->>'almacen', ''),
            coalesce(v_item->>'lote', ''),
            v_item->>'unidad',
            coalesce((v_item->>'libre')::numeric, 0),
            coalesce((v_item->>'valor')::numeric, 0)
        )
        on conflict (fecha_corte, material, centro, almacen, lote)
        do update set libre = excluded.libre, valor = excluded.valor, unidad = excluded.unidad;
        v_rows := v_rows + 1;
    end loop;

    return jsonb_build_object('fecha_corte', v_fecha, 'filas', v_rows);
end $$;

-- Fija o borra el mínimo manual de un EPP (p_minimo null = volver a automático).
create or replace function public.guardar_stock_minimo(p_material text, p_minimo numeric, p_clave text)
returns jsonb
language plpgsql
security definer
set search_path = public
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
        on conflict (material) do update
            set minimo = excluded.minimo, actualizado_en = now();
    end if;

    return jsonb_build_object('material', p_material, 'minimo', p_minimo);
end $$;

-- Registra una solpe (queda en tránsito y deja de pedirse).
create or replace function public.registrar_solpe(p_material text, p_cantidad numeric, p_nota text, p_clave text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_id bigint;
begin
    if p_clave is distinct from (select valor from config where clave = 'clave_carga') then
        raise exception 'Clave de carga inválida';
    end if;

    insert into solpe (material, cantidad, nota)
    values (p_material, p_cantidad, p_nota)
    returning id into v_id;

    return jsonb_build_object('id', v_id, 'material', p_material, 'cantidad', p_cantidad);
end $$;

-- Cambia el estado de una solpe (recibida / anulada).
create or replace function public.estado_solpe(p_id bigint, p_estado text, p_clave text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
    if p_clave is distinct from (select valor from config where clave = 'clave_carga') then
        raise exception 'Clave de carga inválida';
    end if;
    if p_estado not in ('emitida','recibida','anulada') then
        raise exception 'Estado inválido: %', p_estado;
    end if;
    update solpe set estado = p_estado where id = p_id;
    return jsonb_build_object('id', p_id, 'estado', p_estado);
end $$;

grant execute on function public.cargar_stock(jsonb, text)               to anon, authenticated;
grant execute on function public.guardar_stock_minimo(text, numeric, text) to anon, authenticated;
grant execute on function public.registrar_solpe(text, numeric, text, text) to anon, authenticated;
grant execute on function public.estado_solpe(bigint, text, text)         to anon, authenticated;
