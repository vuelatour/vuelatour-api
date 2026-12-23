-- 20261223000001_caja_chica_cierre_y_cambio_fondo — dry-run (CUERPO copiado de la migración; pruebas a mano).
-- Proyecto PROD: bjesduasnzbzywofukbf (confirmar el ref antes de correrlo).
-- DRY-RUN: corre la migración y pruebas con escrituras REALES y lo revierte
-- TODO. Debe terminar en ERROR con el texto «DRYRUN_OK: …». Cualquier otro
-- error ⇒ NO aplicar y avisar.
-- No lleva sentencias destructivas: se puede correr por MCP o en el SQL
-- Editor. Por eso NO prueba borrados: que la bitácora no se pueda quitar
-- mientras un movimiento la cite se comprueba leyendo la llave foránea en el
-- catálogo (sin regla de borrado = «no action»).
--
-- Las filas de prueba van DESPUÉS del cuerpo (regla del workspace): un
-- renglón de bitácora y dos AJUSTE (el de la caja y su espejo en la caja
-- madre) sobre una caja vinculada que YA existe, más un cambio real del monto
-- de ese fondo. Sin secuencias que gastar.

begin;

-- >>> CUERPO
create table if not exists public.caja_chica_fondo_cambio (
  id uuid primary key default gen_random_uuid(),
  fondo_id uuid not null references public.caja_chica_fondo(id),
  motivo text not null,
  fecha date not null,
  monto_anterior numeric(12,2),
  monto_nuevo numeric(12,2),
  fondo_origen_id uuid references public.caja_chica_fondo(id),
  notas text,
  created_by uuid references public.usuario(id),
  created_at timestamptz not null default now(),
  constraint caja_chica_fondo_cambio_motivo_chk
    check (motivo in ('CAMBIO_MONTO', 'CIERRE', 'REAPERTURA')),
  constraint caja_chica_fondo_cambio_montos_chk
    check (
      (monto_anterior is null or monto_anterior > 0)
      and (monto_nuevo is null or monto_nuevo > 0)
    )
);

alter table public.caja_chica_fondo_cambio enable row level security;

create index if not exists idx_caja_chica_fondo_cambio_fondo
  on public.caja_chica_fondo_cambio (fondo_id, fecha);

create index if not exists idx_caja_chica_fondo_cambio_origen
  on public.caja_chica_fondo_cambio (fondo_origen_id)
  where fondo_origen_id is not null;

alter table public.caja_chica_movimiento
  add column if not exists cambio_fondo_id uuid
  references public.caja_chica_fondo_cambio(id);

create index if not exists idx_caja_chica_mov_cambio_fondo
  on public.caja_chica_movimiento (cambio_fondo_id)
  where cambio_fondo_id is not null;

comment on table public.caja_chica_fondo_cambio is
  'Bitácora del fondo de caja chica: CAMBIO_MONTO (monto_anterior → monto_nuevo), CIERRE (monto_anterior = el fondo que tenía) y REAPERTURA (monto_nuevo = el fondo con que reabre). fondo_origen_id = la caja madre en ese momento. El API calcula con ella el fondo vigente de cada renglón del libro y el cuadre de la caja madre.';

comment on column public.caja_chica_movimiento.cambio_fondo_id is
  'AJUSTE que nació de un cambio de fondo o de un cierre de caja (entrega de la diferencia o devolución del efectivo) y su espejo en la caja madre. NULL = movimiento normal.';

insert into public.caja_chica_fondo_cambio
  (fondo_id, motivo, fecha, monto_anterior, monto_nuevo, fondo_origen_id,
   notas, created_by, created_at)
select f.id, 'CAMBIO_MONTO', m.fecha, 5000, 7000, f.fondo_origen_id,
       'Aumento del 21-dic-2026 hecho a mano: se editó el monto del fondo y la reposición de $6,975.00 llevó $4,975.00 de gastos más $2,000.00 de aumento. Renglón sembrado por la migración 20261223000001.',
       m.registrado_por, m.created_at - interval '1 second'
  from public.caja_chica_fondo f
  join public.caja_chica_movimiento m on m.fondo_id = f.id
 where f.id = 'a1eaf46d-b04c-4591-a2fb-11547603efd1'
   and f.monto_fondo = 7000
   and m.tipo::text = 'REPOSICION'
   and m.fecha = date '2026-12-21'
   and m.monto = 6975
   and not exists (
     select 1 from public.caja_chica_fondo_cambio c where c.fondo_id = f.id
   );
-- <<< CUERPO

do $t$
declare
  c_greg constant uuid := 'a1eaf46d-b04c-4591-a2fb-11547603efd1';
  v_usuario uuid;
  v_fondo uuid;
  v_madre uuid;
  v_moneda public.moneda;
  v_monto numeric;
  v_txt text;
  v_n integer;
  v_rls boolean;
  v_cambio uuid;
  v_mov uuid;
  v_espejo uuid;
  v_constraint text;
  v_choco boolean;
  v_repo timestamptz;
  v_sembrado timestamptz;
  v_tipo "char";
begin
  select id into v_usuario from public.usuario order by created_at limit 1;
  select f.id, f.fondo_origen_id, f.moneda, f.monto_fondo
    into v_fondo, v_madre, v_moneda, v_monto
    from public.caja_chica_fondo f
   where f.fondo_origen_id is not null and f.activo and f.monto_fondo is not null
   order by f.created_at
   limit 1;
  if v_usuario is null or v_fondo is null or v_madre is null then
    raise exception 'DRYRUN T0: faltan datos base (usuario %, caja %, madre %)', v_usuario, v_fondo, v_madre;
  end if;

  -- T1: la tabla tiene las columnas esperadas, con RLS y sin políticas.
  select string_agg(column_name || ':' || data_type || ':' || is_nullable, ',' order by ordinal_position)
    into v_txt
    from information_schema.columns
   where table_schema = 'public' and table_name = 'caja_chica_fondo_cambio';
  if v_txt is distinct from
     'id:uuid:NO,fondo_id:uuid:NO,motivo:text:NO,fecha:date:NO,monto_anterior:numeric:YES,monto_nuevo:numeric:YES,fondo_origen_id:uuid:YES,notas:text:YES,created_by:uuid:YES,created_at:timestamp with time zone:NO' then
    raise exception 'DRYRUN T1: columnas inesperadas: %', coalesce(v_txt, '(no existe)');
  end if;
  select relrowsecurity into v_rls from pg_class where oid = 'public.caja_chica_fondo_cambio'::regclass;
  select count(*) into v_n from pg_policies where schemaname = 'public' and tablename = 'caja_chica_fondo_cambio';
  if v_rls is not true or v_n <> 0 then
    raise exception 'DRYRUN T1: RLS % con % política(s) (esperaba habilitado y 0)', v_rls, v_n;
  end if;

  -- T2: la columna nueva del movimiento existe, admite null y ninguna fila
  -- existente quedó marcada.
  select data_type || '|' || is_nullable || '|' || coalesce(column_default, '')
    into v_txt
    from information_schema.columns
   where table_schema = 'public' and table_name = 'caja_chica_movimiento'
     and column_name = 'cambio_fondo_id';
  if v_txt is distinct from 'uuid|YES|' then
    raise exception 'DRYRUN T2: columna inesperada: %', coalesce(v_txt, '(no existe)');
  end if;
  select count(*) into v_n from public.caja_chica_movimiento where cambio_fondo_id is not null;
  if v_n <> 0 then
    raise exception 'DRYRUN T2: % movimiento(s) existentes ya marcados', v_n;
  end if;

  -- T3: las llaves foráneas nuevas NO traen regla de borrado («a» = no
  -- action): la bitácora no se va sola ni se puede quitar mientras un
  -- movimiento la cite.
  select count(*) into v_n
    from pg_constraint
   where contype = 'f' and confdeltype = 'a'
     and (
       (conrelid = 'public.caja_chica_fondo_cambio'::regclass
        and confrelid in ('public.caja_chica_fondo'::regclass, 'public.usuario'::regclass))
       or (conrelid = 'public.caja_chica_movimiento'::regclass
           and confrelid = 'public.caja_chica_fondo_cambio'::regclass)
     );
  if v_n <> 4 then
    raise exception 'DRYRUN T3: % llave(s) foránea(s) sin regla de borrado (esperaba 4)', v_n;
  end if;
  select confdeltype into v_tipo
    from pg_constraint
   where contype = 'f' and conrelid = 'public.caja_chica_movimiento'::regclass
     and confrelid = 'public.caja_chica_fondo_cambio'::regclass;
  if v_tipo is distinct from 'a' then
    raise exception 'DRYRUN T3: movimiento → bitácora con regla «%»', v_tipo;
  end if;

  -- T4: el renglón sembrado de Gregorio: UNO, de 5,000 a 7,000, con la fecha
  -- de su reposición del 21-dic y UN SEGUNDO antes de ella.
  select count(*) into v_n from public.caja_chica_fondo_cambio;
  if v_n <> 1 then
    raise exception 'DRYRUN T4: la siembra dejó % renglón(es) (esperaba 1)', v_n;
  end if;
  select m.created_at into v_repo
    from public.caja_chica_movimiento m
   where m.fondo_id = c_greg and m.tipo::text = 'REPOSICION'
     and m.fecha = date '2026-12-21' and m.monto = 6975;
  select c.created_at,
         c.motivo || '|' || c.fecha || '|' || c.monto_anterior || '|' || c.monto_nuevo
           || '|' || coalesce(c.fondo_origen_id::text, '(sin madre)')
           || '|' || (c.created_by is not null)::text
    into v_sembrado, v_txt
    from public.caja_chica_fondo_cambio c
   where c.fondo_id = c_greg;
  if v_txt is distinct from
     'CAMBIO_MONTO|2026-12-21|5000.00|7000.00|9c8dfa6b-1647-45bc-b302-74827f45a603|true' then
    raise exception 'DRYRUN T4: renglón sembrado inesperado: %', coalesce(v_txt, '(no existe)');
  end if;
  if v_repo is null or v_sembrado is distinct from v_repo - interval '1 second' then
    raise exception 'DRYRUN T4: sembrado % vs reposición %', v_sembrado, v_repo;
  end if;

  -- T5: reaplicar la siembra NO duplica (la guarda «bitácora vacía»).
  insert into public.caja_chica_fondo_cambio
    (fondo_id, motivo, fecha, monto_anterior, monto_nuevo, fondo_origen_id, notas, created_by, created_at)
  select f.id, 'CAMBIO_MONTO', m.fecha, 5000, 7000, f.fondo_origen_id, 'DRYRUN reaplicada',
         m.registrado_por, m.created_at - interval '1 second'
    from public.caja_chica_fondo f
    join public.caja_chica_movimiento m on m.fondo_id = f.id
   where f.id = c_greg
     and f.monto_fondo = 7000
     and m.tipo::text = 'REPOSICION'
     and m.fecha = date '2026-12-21'
     and m.monto = 6975
     and not exists (
       select 1 from public.caja_chica_fondo_cambio c where c.fondo_id = f.id
     );
  get diagnostics v_n = row_count;
  if v_n <> 0 then
    raise exception 'DRYRUN T5: reaplicar la siembra insertó % renglón(es)', v_n;
  end if;

  -- T6: un motivo que no existe ⇒ lo rechaza el CHECK del motivo.
  v_choco := false;
  begin
    insert into public.caja_chica_fondo_cambio (fondo_id, motivo, fecha)
    values (v_fondo, 'OTRO', current_date);
  exception when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    v_choco := true;
  end;
  if not v_choco or v_constraint is distinct from 'caja_chica_fondo_cambio_motivo_chk' then
    raise exception 'DRYRUN T6: el motivo inválido no chocó con su CHECK (%)', v_constraint;
  end if;

  -- T7: un monto en cero ⇒ lo rechaza el CHECK de montos.
  v_choco := false;
  begin
    insert into public.caja_chica_fondo_cambio (fondo_id, motivo, fecha, monto_anterior, monto_nuevo)
    values (v_fondo, 'CAMBIO_MONTO', current_date, v_monto, 0);
  exception when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    v_choco := true;
  end;
  if not v_choco or v_constraint is distinct from 'caja_chica_fondo_cambio_montos_chk' then
    raise exception 'DRYRUN T7: el monto en cero no chocó con su CHECK (%)', v_constraint;
  end if;

  -- T8: lo que escribe el API al AUMENTAR un fondo entregando la diferencia:
  -- bitácora → monto del fondo → AJUSTE marcado → espejo marcado en la madre.
  insert into public.caja_chica_fondo_cambio
    (fondo_id, motivo, fecha, monto_anterior, monto_nuevo, fondo_origen_id, notas, created_by)
  values
    (v_fondo, 'CAMBIO_MONTO', current_date, v_monto, v_monto + 2000, v_madre, 'DRYRUN 20261223000001', v_usuario)
  returning id into v_cambio;

  update public.caja_chica_fondo set monto_fondo = v_monto + 2000, updated_by = v_usuario where id = v_fondo;
  get diagnostics v_n = row_count;
  if v_n <> 1 then
    raise exception 'DRYRUN T8: el cambio de monto tocó % caja(s)', v_n;
  end if;

  insert into public.caja_chica_movimiento
    (fondo_id, tipo, monto, moneda, fecha, referencia, notas, cambio_fondo_id, registrado_por, created_by, updated_by)
  values
    (v_fondo, 'AJUSTE', 2000, v_moneda, current_date, 'Aumento de fondo: DRYRUN', 'DRYRUN 20261223000001', v_cambio, v_usuario, v_usuario, v_usuario)
  returning id into v_mov;

  insert into public.caja_chica_movimiento
    (fondo_id, tipo, monto, moneda, fecha, referencia, notas, espejo_de_id, cambio_fondo_id, registrado_por, created_by, updated_by)
  values
    (v_madre, 'AJUSTE', -2000, v_moneda, current_date, 'Aumento de fondo a DRYRUN', 'Espejo automático del movimiento en la caja vinculada.', v_mov, v_cambio, v_usuario, v_usuario, v_usuario)
  returning id into v_espejo;

  select count(*) into v_n from public.caja_chica_movimiento where cambio_fondo_id = v_cambio;
  if v_n <> 2 then
    raise exception 'DRYRUN T8: % movimiento(s) marcados (esperaba 2)', v_n;
  end if;

  -- T9: corregir la FECHA del ajuste y de su espejo (lo único que el API deja
  -- mover) pasa por los disparadores de la tabla.
  update public.caja_chica_movimiento
     set fecha = current_date - 1, updated_by = v_usuario
   where id in (v_mov, v_espejo);
  get diagnostics v_n = row_count;
  if v_n <> 2 then
    raise exception 'DRYRUN T9: la corrección de fecha tocó % movimiento(s)', v_n;
  end if;

  -- T10: un movimiento que cita una bitácora que no existe ⇒ lo rechaza la
  -- llave foránea.
  v_choco := false;
  begin
    insert into public.caja_chica_movimiento
      (fondo_id, tipo, monto, moneda, fecha, cambio_fondo_id, registrado_por)
    values (v_fondo, 'AJUSTE', 1, v_moneda, current_date, gen_random_uuid(), v_usuario);
  exception when foreign_key_violation then
    v_choco := true;
  end;
  if not v_choco then
    raise exception 'DRYRUN T10: la llave foránea de cambio_fondo_id no rechazó un id inexistente';
  end if;

  -- T11: CIERRE con devolución (AJUSTE negativo marcado) y REAPERTURA.
  insert into public.caja_chica_fondo_cambio
    (fondo_id, motivo, fecha, monto_anterior, monto_nuevo, fondo_origen_id, created_by)
  values (v_fondo, 'CIERRE', current_date, v_monto + 2000, null, v_madre, v_usuario)
  returning id into v_cambio;
  insert into public.caja_chica_movimiento
    (fondo_id, tipo, monto, moneda, fecha, referencia, cambio_fondo_id, registrado_por)
  values (v_fondo, 'AJUSTE', -150.5, v_moneda, current_date, 'Devolución por cierre de caja', v_cambio, v_usuario);
  update public.caja_chica_fondo set activo = false, updated_by = v_usuario where id = v_fondo;
  insert into public.caja_chica_fondo_cambio
    (fondo_id, motivo, fecha, monto_anterior, monto_nuevo, fondo_origen_id, created_by)
  values (v_fondo, 'REAPERTURA', current_date, null, v_monto + 2000, v_madre, v_usuario);
  update public.caja_chica_fondo set activo = true, updated_by = v_usuario where id = v_fondo;

  select count(*) into v_n from public.caja_chica_fondo_cambio where fondo_id = v_fondo
     and notas is distinct from 'DRYRUN reaplicada';
  if v_n < 3 then
    raise exception 'DRYRUN T11: la caja de prueba tiene % renglón(es) de bitácora (esperaba al menos 3)', v_n;
  end if;

  raise exception 'DRYRUN_OK: tabla y columna creadas, siembra de Gregorio 1 renglón (5,000 → 7,000, un segundo antes de su reposición), CHECKs y llaves probados con escrituras reales; todo revertido';
end
$t$;

rollback;
