-- =============================================================================
-- LA BITÁCORA DEL GASTO REGISTRA LA UNIDAD DE NEGOCIO (10-dic-2026, API
-- 0.0.159, invariante 153)
--
-- `20261210000001` separó la tienda («Air Shop») de VuelaTour con
-- `gasto.unidad_negocio`. Mover un gasto entre las dos (`PATCH
-- /v1/expenses/:id/unidad`) cambia en qué libros cuenta ese dinero, y la
-- bitácora (`tg_gasto_bitacora`) audita una lista EXPLÍCITA de columnas: sin
-- nombrar esta, el movimiento no dejaba rastro de quién lo hizo ni cuándo
-- (regla del cliente desde el cardex: «sepamos quién lo hizo»).
--
-- Cambio ÚNICO: `unidad_negocio` entra a la lista. En el ALTA solo se anota
-- cuando el gasto nace de la tienda: el valor por defecto (VUELATOUR) no es
-- noticia y ensuciaría la bitácora de todos los gastos nuevos.
--
-- El trigger es AFTER (ve el valor final, ya con lo que escribe
-- `trg_gasto_unidad_negocio`). Sin DDL de tablas, sin tocar filas.
-- =============================================================================

create or replace function public.tg_gasto_bitacora()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
declare
  cols text[] := array[
    'monto','propina','moneda','tc_gasto','categoria','fecha_gasto',
    'vuelo_id','aeronave_id','escala_id','medio_pago','tarjeta_terminacion',
    'proveedor_id','foto_url','notas','lugar','litros','tipo_combustible',
    'fecha_hora_carga','estatus_comprobante','estatus_facturacion',
    'folio_ticket','conciliado','tua_incluida','es_pago_afac','por_pagar',
    'cuenta_bancaria_id','es_pago_operador_externo','unidad_negocio'
  ];
  v_diff jsonb := '{}'::jsonb;
  v_old jsonb;
  v_new jsonb;
  c text;
begin
  if tg_op = 'INSERT' then
    v_new := to_jsonb(new);
    foreach c in array cols loop
      -- La unidad por defecto (VUELATOUR) no es noticia: en el alta solo se
      -- anota cuando el gasto nace de la tienda.
      if c = 'unidad_negocio' and v_new->>c = 'VUELATOUR' then
        continue;
      end if;
      if v_new->c is not null and v_new->c <> 'null'::jsonb then
        v_diff := v_diff || jsonb_build_object(c, jsonb_build_object('antes', null, 'despues', v_new->c));
      end if;
    end loop;
    insert into public.gasto_bitacora (gasto_id, vuelo_id, accion, actor_id, diff)
    values (new.id, new.vuelo_id, 'INSERT', new.created_by, v_diff);
    return new;
  elsif tg_op = 'UPDATE' then
    v_old := to_jsonb(old);
    v_new := to_jsonb(new);
    foreach c in array cols loop
      if v_old->c is distinct from v_new->c then
        v_diff := v_diff || jsonb_build_object(c, jsonb_build_object('antes', v_old->c, 'despues', v_new->c));
      end if;
    end loop;
    if v_diff = '{}'::jsonb then
      return new;
    end if;
    insert into public.gasto_bitacora (gasto_id, vuelo_id, accion, actor_id, diff)
    values (new.id, coalesce(new.vuelo_id, old.vuelo_id), 'UPDATE', new.updated_by, v_diff);
    return new;
  else
    -- Baja del gasto: tg_op vale el mismo texto de siempre.
    insert into public.gasto_bitacora (gasto_id, vuelo_id, accion, actor_id, diff, snapshot)
    values (old.id, old.vuelo_id, tg_op, old.updated_by, '{}'::jsonb, to_jsonb(old));
    return old;
  end if;
end
$function$;

-- Verificación --------------------------------------------------------------
do $$
begin
  if position('unidad_negocio' in pg_get_functiondef('public.tg_gasto_bitacora'::regproc)) = 0 then
    raise exception 'MIGRACION_FALLA: tg_gasto_bitacora no audita unidad_negocio';
  end if;
  if position('es_pago_operador_externo' in pg_get_functiondef('public.tg_gasto_bitacora'::regproc)) = 0 then
    raise exception 'MIGRACION_FALLA: tg_gasto_bitacora perdió es_pago_operador_externo';
  end if;
end $$;
