-- 20261223000001_caja_chica_cierre_y_cambio_fondo.sql
--
-- CAJA CHICA: CIERRE GUIADO Y «AUMENTO DE FONDO» COMO MOVIMIENTO PROPIO
-- (23-dic-2026, API 0.0.162, invariante 155).
--
-- Pedido de la oficina (Marie, WhatsApp 23-dic-2026), dos casos:
--   1. «ya se dio de baja un piloto, pero este piloto gastó todo su fondo en
--      efectivo … si le doy reembolsar en mi caja, se me va a mover todo».
--      La caja de quien se va se CIERRA, no se le repone; pero el cierre era
--      un interruptor sin confirmación, las cajas cerradas no se veían y la
--      caja madre perdía el cuadre al cambiar lo asignado.
--   2. «para aumento de fondo … me metí en editar y coloqué ahí más fondo …
--      le tuve que poner en reposición 2000 más … esos 2000 solo son de
--      aumento de fondo y no de reembolso de gastos». El monto del fondo se
--      editaba sin dejar rastro y TODO el historial se recalculaba con el
--      monto de hoy: el Excel de la reposición rotulaba el aumento como «por
--      reponer que venía de antes».
--
-- QUÉ HACE (ADITIVA: una tabla, una columna, tres índices y UN renglón):
--   1. `caja_chica_fondo_cambio`: la BITÁCORA del fondo. Un renglón por
--      CAMBIO_MONTO (de cuánto a cuánto), CIERRE (con el fondo que tenía) y
--      REAPERTURA. `fondo_origen_id` guarda la caja madre DE ESE MOMENTO: la
--      madre lee de ahí cuánto cambió lo que «debe estar en su caja» desde su
--      última reposición, aunque después se quite el vínculo.
--   2. `caja_chica_movimiento.cambio_fondo_id`: marca el AJUSTE que nació de
--      un cambio de fondo o de un cierre (la entrega de la diferencia, la
--      devolución del efectivo) y su espejo en la caja madre. NO hay tipo de
--      movimiento nuevo: son AJUSTE con signo, así todo lector del saldo
--      sigue dando la misma cifra y el AJUSTE no corta el periodo de una
--      reposición.
--   3. Siembra UN renglón: el aumento de Gregorio Jurado del 21-dic-2026
--      (5,000 → 7,000), que la oficina hizo a mano. Se fecha un segundo ANTES
--      de su reposición de $6,975.00 para que el libro lo ponga antes de ella
--      y el Excel de esa reposición diga «Aumento de fondo $2,000.00». Lleva
--      guarda: solo entra si esa reposición existe, el fondo sigue en 7,000 y
--      la bitácora del fondo está vacía (reaplicar no duplica; en otra base
--      no hace nada).
--
-- El dinero NO vive aquí: saldos, por reponer y cuadres los calcula el API
-- (`common/caja-chica-saldo.util.ts`, `common/caja-chica-madre.util.ts`).
-- Sin disparadores ni funciones. RLS habilitado sin políticas, como el resto
-- de caja chica (el API entra con la llave de servicio).
--
-- ORDEN DE DEPLOY: esta migración ANTES del API 0.0.162 (el API nuevo lee la
-- tabla y la columna en cada libro). Un API anterior no las nombra: no le
-- afecta.
--
-- REVERSA: no hace falta para volver a un API anterior. Si se quisiera
-- retirar, se quitan la columna y la tabla desde el SQL Editor.
--
-- Se puede aplicar por MCP (no lleva sentencias destructivas); después,
-- `get_advisors`.
--
-- APLICADA en prod (bjesduasnzbzywofukbf) el 23-dic-2026 por MCP, después de
-- correr el dry-run (`_dryrun/20261223000001_…dryrun.sql`: terminó en
-- DRYRUN_OK y no dejó nada). Sembró 1 renglón (Gregorio, 5,000 → 7,000).
-- Registrada en `supabase_migrations.schema_migrations`. Advisors: nada
-- nuevo (la tabla solo aparece en el aviso informativo «RLS sin políticas»,
-- como todas).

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
