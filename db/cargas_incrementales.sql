-- Aplicar sobre el esquema existente con stock_exclusiones.sql instalado.
-- Actualiza funciones y vistas sin borrar los datos ya cargados.
begin;

create table if not exists precio_consumo_base (
    material text primary key,
    precio numeric(12,4) not null check (precio >= 0)
);
alter table precio_consumo_base enable row level security;
drop policy if exists lectura_precio_consumo_base on precio_consumo_base;
create policy lectura_precio_consumo_base on precio_consumo_base
    for select to anon, authenticated using (true);
grant select on precio_consumo_base to anon, authenticated;

insert into precio_consumo_base (material, precio)
select distinct on (p.material) p.material, p.precio
from precios p
where p.vigente_desde <= (now() at time zone 'America/Lima')::date
  and exists (select 1 from consumo c where c.material = p.material)
order by p.material, p.vigente_desde desc
on conflict (material) do nothing;

create or replace view vw_consumo_persona
with (security_invoker = true) as
select co.fecha, co.dni, pe.nombre, pu.nombre as puesto, pe.ceco, cc.descripcion as ceco_desc,
       s.nombre as seccion, co.material, e.descripcion, f.nombre as familia,
       co.cantidad, coalesce(historico.precio, base.precio, 0)::numeric(12,4) as precio,
       round(co.cantidad * coalesce(historico.precio, base.precio, 0), 2)::numeric(12,2) as valor
from consumo co
join personas pe       on pe.dni = co.dni
left join puestos pu   on pu.id = pe.puesto_id
left join centros_costo cc on cc.codigo = coalesce(pe.ceco,'SIN-CECO')
left join secciones s  on s.id = cc.seccion_id
join epp e on e.material = co.material
left join familias f on f.id = e.familia_id
left join lateral (
    select pr.precio from precios pr
    where pr.material = co.material and pr.vigente_desde <= co.fecha
    order by pr.vigente_desde desc limit 1
) historico on true
left join precio_consumo_base base on base.material = co.material;

create or replace view vw_consumo_persona_agrupado as
select c.dni,
       coalesce(p.nombre, 'DNI: '::text || c.dni::text)  as nombre,
       coalesce(pu.nombre, 'SIN PUESTO'::text)           as puesto,
       coalesce(cc.descripcion, 'SIN CECO'::text)        as ceco_desc,
       coalesce(s.nombre, 'SIN ÁREA'::text)              as seccion,
       to_char(c.fecha::timestamp with time zone, 'YYYY-MM'::text) as mes,
       c.material,
       sum(c.cantidad)                                   as cantidad,
       sum(coalesce(pr.precio, base.precio, 0::numeric) * c.cantidad) as valor,
       p.ceco                                            as ceco,
       coalesce(g.nombre, 'Sin asignar'::text)           as gerencia
from consumo c
left join personas p        on c.dni = p.dni
left join puestos pu        on p.puesto_id = pu.id
left join centros_costo cc  on p.ceco = cc.codigo
left join secciones s       on cc.seccion_id = s.id
left join gerencias g       on g.id = s.gerencia_id
left join lateral (
    select precios.precio from precios
    where precios.material = c.material and precios.vigente_desde <= c.fecha
    order by precios.vigente_desde desc limit 1
) pr on true
left join precio_consumo_base base on base.material = c.material
where c.dni is not null and c.dni <> ''::bpchar
group by c.dni, p.nombre, pu.nombre, cc.descripcion, s.nombre,
         (to_char(c.fecha::timestamp with time zone, 'YYYY-MM'::text)),
         c.material, p.ceco, g.nombre;

create or replace view vw_consumo_plaza
with (security_invoker = true) as
select pl.id as plaza_id, pu.nombre as puesto, pl.ceco, cc.descripcion as ceco_desc,
       count(distinct co.dni) as personas,
       count(co.id)           as lineas,
       count(distinct co.material) as epp_distintos,
       sum(round(co.cantidad * coalesce(historico.precio, base.precio, 0), 2))::numeric(14,2) as valor_total
from consumo co
join personas pe      on pe.dni = co.dni
join plazas pl        on pl.puesto_id = pe.puesto_id
                     and pl.ceco = coalesce(pe.ceco,'SIN-CECO')
join puestos pu       on pu.id = pl.puesto_id
join centros_costo cc on cc.codigo = pl.ceco
left join lateral (
    select pr.precio from precios pr
    where pr.material = co.material and pr.vigente_desde <= co.fecha
    order by pr.vigente_desde desc limit 1
) historico on true
left join precio_consumo_base base on base.material = co.material
group by pl.id, pu.nombre, pl.ceco, cc.descripcion;

create or replace view vw_calidad_datos
with (security_invoker = true) as
select count(*)                                                          as lineas,
       count(*) filter (where estado = 'ok')                             as ok,
       count(*) filter (where estado = 'sin_dni')                        as sin_dni,
       count(*) filter (where estado = 'dni_huerfano')                   as dni_huerfano,
       coalesce(sum(round(cantidad * coalesce(historico.precio, base.precio, 0), 2)), 0)::numeric(14,2)      as valor_total,
       coalesce(sum(round(cantidad * coalesce(historico.precio, base.precio, 0), 2)) filter (where estado='ok'), 0)::numeric(14,2) as valor_ok,
       coalesce(sum(round(cantidad * coalesce(historico.precio, base.precio, 0), 2)) filter (where estado='sin_dni'), 0)::numeric(14,2) as valor_sin_dni,
       coalesce(sum(round(cantidad * coalesce(historico.precio, base.precio, 0), 2)) filter (where estado='dni_huerfano'), 0)::numeric(14,2) as valor_huerfano
from consumo co
left join lateral (
    select pr.precio from precios pr
    where pr.material = co.material and pr.vigente_desde <= co.fecha
    order by pr.vigente_desde desc limit 1
) historico on true
left join precio_consumo_base base on base.material = co.material;

alter table stock_corte add column if not exists observado_en date;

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

revoke all on function public.cargar_incremental(jsonb, text) from public;
grant execute on function public.cargar_incremental(jsonb, text) to anon, authenticated;

-- El cliente antiguo dividia el consumo en lotes sin respetar el cierre del dia.
create or replace function public.cargar_todo(p jsonb, p_clave text) returns jsonb
language plpgsql set search_path = public as $$
begin
    raise exception 'Actualiza la pagina para usar la carga incremental.';
end $$;

commit;
