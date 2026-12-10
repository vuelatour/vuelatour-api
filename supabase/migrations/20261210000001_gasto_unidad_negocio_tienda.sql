-- 20261210000001_gasto_unidad_negocio_tienda.sql
--
-- LA TIENDA («Air Shop») ES OTRO NEGOCIO (10-dic-2026, API 0.0.159,
-- invariante 153). Pedido del cliente: «lo de la tienda debemos aislarlo como
-- si fuera un módulo de otra empresa completamente aparte, pero que sí le
-- pueda vender de forma sencilla las refacciones a un avión … que esa tienda
-- tenga sus propios gastos, balance, conciliación, ingresos».
--
-- Hasta hoy el dinero de la tienda se distinguía por DEDUCCIÓN (compra_id,
-- categoría REFACCION, medio BODEGA) y cada libro de VuelaTour decidía por su
-- cuenta: los pagos de una compra de mercancía caían en «otros gastos» del
-- Balance general como gasto de VuelaTour. Ahora cada gasto DICE de quién es:
--
--   unidad_negocio = 'VUELATOUR'  (default) dinero de VuelaTour y sus aviones.
--                                 Incluye el cargo de bodega al avión (medio
--                                 BODEGA): es el COSTO del avión y, visto
--                                 desde la tienda, su VENTA.
--   unidad_negocio = 'TIENDA'     dinero que salió POR la tienda: pagos de
--                                 sus compras y sus gastos propios. Nunca es
--                                 costo de un avión ni de un vuelo.
--
-- Aditiva: columna con default, dos CHECK y un trigger. Ninguna fila cambia
-- de monto, fecha, categoría ni avión.

-- 1) Columna -----------------------------------------------------------------
alter table public.gasto
  add column if not exists unidad_negocio text not null default 'VUELATOUR';

comment on column public.gasto.unidad_negocio is
  'De qué negocio es el dinero: VUELATOUR (default; incluye el cargo de bodega al avión) o TIENDA (Air Shop: pagos de sus compras y sus gastos propios). Un gasto con compra_id es SIEMPRE de la tienda (trigger trg_gasto_unidad_negocio). Los libros de VuelaTour dejan fuera TIENDA.';

alter table public.gasto
  add constraint gasto_unidad_negocio_chk
  check (unidad_negocio in ('VUELATOUR', 'TIENDA'));

-- 2) Un gasto de la tienda nunca es costo de un avión -------------------------
alter table public.gasto
  add constraint gasto_tienda_sin_avion_chk
  check (
    unidad_negocio <> 'TIENDA'
    or (
      aeronave_id is null
      and vuelo_id is null
      and escala_id is null
      and inventario_movimiento_id is null
    )
  );

-- 3) Un pago de compra ES de la tienda, venga de donde venga el write ---------
create or replace function public.tg_gasto_unidad_negocio()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.compra_id is not null then
    new.unidad_negocio := 'TIENDA';
  end if;
  return new;
end;
$$;

comment on function public.tg_gasto_unidad_negocio() is
  'Un gasto ligado a una compra de la tienda (compra_id) es de la unidad TIENDA, lo mande quien lo mande. Desligarlo NO lo regresa solo a VuelaTour: eso lo decide la oficina.';

create trigger trg_gasto_unidad_negocio
  before insert or update of compra_id, unidad_negocio
  on public.gasto
  for each row
  execute function public.tg_gasto_unidad_negocio();

-- 4) Lo que YA era de la tienda ------------------------------------------------
-- AL FINAL a proposito: ningun DDL sobre `gasto` despues de un UPDATE (un
-- trigger diferido dejaria eventos pendientes y el ALTER reventaria 55006).
-- (a) Pagos de una compra de la tienda (mercancía, envío, impuestos, otros).
update public.gasto
   set unidad_negocio = 'TIENDA'
 where compra_id is not null
   and unidad_negocio <> 'TIENDA';

-- (b) Refacciones capturadas como gasto SIN avión, SIN vuelo y que no son un
--     cargo de bodega: mercancía de la tienda que aún no se registra como
--     compra (la tarjeta «Refacciones por convertir»). Las refacciones CON
--     avión se quedan en VuelaTour: son costo directo de ese avión.
update public.gasto
   set unidad_negocio = 'TIENDA'
 where categoria::text = 'REFACCION'
   and compra_id is null
   and aeronave_id is null
   and vuelo_id is null
   and escala_id is null
   and inventario_movimiento_id is null
   and medio_pago::text <> 'BODEGA'
   and unidad_negocio <> 'TIENDA';
