// Mismos stubs que expenses.service.compra-del-gasto.spec.ts.
jest.mock('../realtime/notifications.service', () => ({
  NotificationsService: class {},
}));
jest.mock('../vision/vision.service', () => ({ VisionService: class {} }));
jest.mock('../pyservices/pyservices.service', () => ({
  PyservicesService: class {},
}));

import { HttpException } from '@nestjs/common';
import { ExpensesService } from './expenses.service';
import { CategoriaGasto, MedioPago, Moneda } from './dto/expenses.dto';
import type { CreateGastoDto, ListGastosQuery } from './dto/expenses.dto';
import type { SupabaseService } from '../supabase/supabase.service';
import type { NotificationsService } from '../realtime/notifications.service';
import { Rol } from '../../common/types/auth.types';

/**
 * UNIDAD DE NEGOCIO DEL GASTO (10-dic-2026, API 0.0.159, invariante 153):
 * la tienda («Air Shop») se lleva aparte de VuelaTour. Aquí se congela lo
 * que hace `ExpensesService` con `gasto.unidad_negocio`:
 *  - el ALTA de un gasto propio de la tienda (solo oficina, sin avión, con
 *    categoría de la tienda) y el alta de siempre, que ni nombra la columna;
 *  - `cambiarUnidad` (`PATCH :id/unidad`): escribe SOLO la unidad, con sus
 *    candados y sin tocar un mes cerrado;
 *  - el PATCH general no la mueve y la lista filtra por ella.
 */
type Llamada = { tabla: string; metodo: string; args: unknown[] };

function armar(
  fila: Record<string, unknown> | null = { id: 'g-nuevo' },
  repartos: Array<Record<string, unknown>> = [],
) {
  const llamadas: Llamada[] = [];
  const supabase = {
    service: {
      from: (tabla: string) => {
        llamadas.push({ tabla, metodo: 'from', args: [tabla] });
        const q: Record<string, unknown> = {};
        const registra =
          (metodo: string) =>
          (...args: unknown[]) => {
            llamadas.push({ tabla, metodo, args });
            return q;
          };
        for (const m of [
          'select',
          'eq',
          'neq',
          'in',
          'is',
          'not',
          'or',
          'gte',
          'lte',
          'ilike',
          'order',
          'range',
          'limit',
          'insert',
          'update',
        ]) {
          q[m] = registra(m);
        }
        q.maybeSingle = () => Promise.resolve({ data: fila, error: null });
        q.then = (resolve: (v: unknown) => unknown) =>
          Promise.resolve({
            data: tabla === 'gasto_reparto' ? repartos : [],
            error: null,
            count: 0,
          }).then(resolve);
        return q;
      },
    },
  } as unknown as SupabaseService;
  const notifications = {
    notifyRole: jest.fn().mockResolvedValue(undefined),
    notifyUser: jest.fn().mockResolvedValue(undefined),
  } as unknown as NotificationsService;
  const nada = {} as never;
  const configuracion = { numero: jest.fn().mockResolvedValue(1) } as never;
  const service = new ExpensesService(
    supabase,
    notifications,
    nada,
    nada,
    configuracion,
    nada,
    nada,
  );
  return { service, llamadas };
}

const de = (llamadas: Llamada[], metodo: string) =>
  llamadas
    .filter((l) => l.metodo === metodo)
    .map((l) => l.args[0] as Record<string, unknown>);

/** El `code` estable y el estatus de un rechazo (o null si no rechazó). */
async function rechazo(
  p: Promise<unknown>,
): Promise<{ status: number; error: string | undefined } | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (!(e instanceof HttpException)) throw e;
    const r = e.getResponse() as { error?: string };
    return { status: e.getStatus(), error: r.error };
  }
}

function dto(extra: Partial<CreateGastoDto> = {}): CreateGastoDto {
  return {
    categoria: CategoriaGasto.PAQUETERIA,
    monto: 503.75,
    moneda: Moneda.MXN,
    fecha_gasto: '2026-12-10',
    medio_pago: MedioPago.TRANSFERENCIA,
    ...extra,
  };
}

describe('alta de un gasto PROPIO de la tienda (invariante 153)', () => {
  beforeEach(() =>
    jest.useFakeTimers().setSystemTime(new Date('2026-12-10T18:00:00Z')),
  );
  afterEach(() => jest.useRealTimers());

  it('con `unidad_negocio: TIENDA` el INSERT nace marcado de la tienda', async () => {
    const { service, llamadas } = armar();
    await service.create(dto({ unidad_negocio: 'TIENDA' }), 'u-1', Rol.ADMIN);
    const fila = de(llamadas, 'insert').find(
      (i) => i.categoria === 'PAQUETERIA',
    );
    expect(fila).toMatchObject({ unidad_negocio: 'TIENDA', monto: 503.75 });
    expect(fila?.aeronave_id ?? null).toBeNull();
    expect(fila?.vuelo_id ?? null).toBeNull();
  });

  it('el alta de siempre NO nombra la columna (la BD pone VUELATOUR)', async () => {
    for (const unidad of [undefined, null, 'VUELATOUR'] as const) {
      const { service, llamadas } = armar();
      await service.create(
        dto(unidad === undefined ? {} : { unidad_negocio: unidad }),
        'u-1',
        Rol.ADMIN,
      );
      const fila = de(llamadas, 'insert').find(
        (i) => i.categoria === 'PAQUETERIA',
      );
      expect(fila).toBeDefined();
      expect(fila).not.toHaveProperty('unidad_negocio');
    }
  });

  it('solo la oficina que lleva la tienda: un piloto o un mecánico ⇒ 403 sin escribir', async () => {
    for (const rol of [Rol.PILOTO, Rol.MECANICO, Rol.FACTURACION]) {
      const { service, llamadas } = armar();
      expect(
        await rechazo(
          service.create(dto({ unidad_negocio: 'TIENDA' }), 'u-1', rol),
        ),
      ).toEqual({ status: 403, error: 'GASTO_TIENDA_SOLO_OFICINA' });
      expect(de(llamadas, 'insert')).toHaveLength(0);
    }
  });

  it('con avión, vuelo o tramo ⇒ 400 GASTO_CON_AVION sin escribir', async () => {
    for (const extra of [
      { aeronave_id: 'a-1' },
      { vuelo_id: 'v-1' },
      { escala_id: 'e-1' },
    ]) {
      const { service, llamadas } = armar();
      expect(
        await rechazo(
          service.create(
            dto({ unidad_negocio: 'TIENDA', ...extra }),
            'u-1',
            Rol.ADMIN,
          ),
        ),
      ).toEqual({ status: 400, error: 'GASTO_CON_AVION' });
      expect(de(llamadas, 'insert')).toHaveLength(0);
    }
  });

  it('una categoría que no es de la tienda (combustible, nómina) ⇒ 400', async () => {
    for (const categoria of [CategoriaGasto.GAS, CategoriaGasto.NOMINA]) {
      const { service, llamadas } = armar();
      expect(
        await rechazo(
          service.create(
            dto({ unidad_negocio: 'TIENDA', categoria }),
            'u-1',
            Rol.ADMIN,
          ),
        ),
      ).toEqual({ status: 400, error: 'CATEGORIA_NO_ES_DE_TIENDA' });
      expect(de(llamadas, 'insert')).toHaveLength(0);
    }
  });

  // El cargo de bodega (`medio_pago = BODEGA`) no se puede CAPTURAR: el DTO
  // no lo trae en `MedioPago` (lo escribe solo el inventario). Su candado
  // vive en `cambiarUnidad`, abajo, y en la BD (`gasto_tienda_sin_avion_chk`).
});

describe('cambiarUnidad — «Mover a Air Shop» / «Regresar a VuelaTour» (invariante 153)', () => {
  const FILA = {
    id: 'g-1',
    categoria: 'OTRO',
    aeronave_id: null,
    vuelo_id: null,
    escala_id: null,
    inventario_movimiento_id: null,
    medio_pago: 'TRANSFERENCIA',
    compra_id: null,
    unidad_negocio: 'VUELATOUR',
  };

  function armarCambio(
    fila: Record<string, unknown> | null,
    repartos: Array<Record<string, unknown>> = [],
  ) {
    const a = armar(fila, repartos);
    const findById = jest
      .spyOn(a.service, 'findById')
      .mockResolvedValue({ id: 'g-1', leido: true } as never);
    const candado = jest
      .spyOn(
        a.service as unknown as {
          candadoMesCerradoGasto: (id: string, c: object) => Promise<void>;
        },
        'candadoMesCerradoGasto',
      )
      .mockResolvedValue(undefined);
    return { ...a, findById, candado };
  }

  it('a la tienda: escribe SOLO la unidad (y quién) y devuelve el gasto', async () => {
    const { service, llamadas, candado } = armarCambio(FILA);
    const r = await service.cambiarUnidad('g-1', 'TIENDA', 'u-9');
    expect(de(llamadas, 'update')).toEqual([
      { unidad_negocio: 'TIENDA', updated_by: 'u-9' },
    ]);
    expect(candado).toHaveBeenCalledWith('g-1', {});
    expect(r).toEqual({ id: 'g-1', leido: true });
  });

  it('de regreso a VuelaTour: lo mismo, al revés', async () => {
    const { service, llamadas } = armarCambio({
      ...FILA,
      unidad_negocio: 'TIENDA',
    });
    await service.cambiarUnidad('g-1', 'VUELATOUR', 'u-9');
    expect(de(llamadas, 'update')).toEqual([
      { unidad_negocio: 'VUELATOUR', updated_by: 'u-9' },
    ]);
  });

  it('repetir la misma unidad no escribe ni pasa por el candado', async () => {
    const { service, llamadas, candado } = armarCambio(FILA);
    const r = await service.cambiarUnidad('g-1', 'VUELATOUR', 'u-9');
    expect(de(llamadas, 'update')).toHaveLength(0);
    expect(candado).not.toHaveBeenCalled();
    expect(r).toEqual({ id: 'g-1', leido: true });
  });

  it('un gasto con avión, vuelo o tramo NO se va a la tienda (409)', async () => {
    for (const extra of [
      { aeronave_id: 'a-1' },
      { vuelo_id: 'v-1' },
      { escala_id: 'e-1' },
    ]) {
      const { service, llamadas } = armarCambio({ ...FILA, ...extra });
      expect(
        await rechazo(service.cambiarUnidad('g-1', 'TIENDA', 'u-9')),
      ).toEqual({ status: 409, error: 'GASTO_CON_AVION' });
      expect(de(llamadas, 'update')).toHaveLength(0);
    }
  });

  it('el cargo de bodega a un avión tampoco: es la venta de la tienda, no su gasto', async () => {
    for (const extra of [
      { medio_pago: 'BODEGA', categoria: 'REFACCION' },
      { inventario_movimiento_id: 'm-1', categoria: 'REFACCION' },
    ]) {
      const { service, llamadas } = armarCambio({ ...FILA, ...extra });
      expect(
        await rechazo(service.cambiarUnidad('g-1', 'TIENDA', 'u-9')),
      ).toEqual({ status: 409, error: 'GASTO_ES_CARGO_DE_BODEGA' });
      expect(de(llamadas, 'update')).toHaveLength(0);
    }
  });

  it('una categoría que no es de la tienda (combustible) no se mueve', async () => {
    const { service, llamadas } = armarCambio({ ...FILA, categoria: 'GAS' });
    expect(
      await rechazo(service.cambiarUnidad('g-1', 'TIENDA', 'u-9')),
    ).toEqual({ status: 409, error: 'CATEGORIA_NO_ES_DE_TIENDA' });
    expect(de(llamadas, 'update')).toHaveLength(0);
  });

  it('el pago de una compra no regresa a VuelaTour (la BD lo volvería a marcar)', async () => {
    const { service, llamadas } = armarCambio({
      ...FILA,
      categoria: 'REFACCION',
      compra_id: 'c-22',
      unidad_negocio: 'TIENDA',
    });
    expect(
      await rechazo(service.cambiarUnidad('g-1', 'VUELATOUR', 'u-9')),
    ).toEqual({ status: 409, error: 'GASTO_DE_COMPRA' });
    expect(de(llamadas, 'update')).toHaveLength(0);
  });

  it('un gasto de un mes cerrado no se mueve: el candado corta ANTES de escribir', async () => {
    const { service, llamadas, candado } = armarCambio(FILA);
    candado.mockRejectedValue(new Error('MES_CERRADO'));
    await expect(service.cambiarUnidad('g-1', 'TIENDA', 'u-9')).rejects.toThrow(
      'MES_CERRADO',
    );
    expect(de(llamadas, 'update')).toHaveLength(0);
  });

  it('gasto que no existe ⇒ 404 GASTO_NO_EXISTE', async () => {
    const { service, llamadas } = armarCambio(null);
    expect(
      await rechazo(service.cambiarUnidad('g-x', 'TIENDA', 'u-9')),
    ).toEqual({ status: 404, error: 'GASTO_NO_EXISTE' });
    expect(de(llamadas, 'update')).toHaveLength(0);
  });

  // ───────────── 0.0.160: unidad + categoría en UNA escritura ─────────────

  it('con categoría: mueve y reclasifica en UN solo UPDATE (mercancía o gasto propio)', async () => {
    for (const categoria of ['REFACCION', 'PAQUETERIA', 'OTRO']) {
      const { service, llamadas } = armarCambio({
        ...FILA,
        categoria: 'INDIRECTO',
      });
      await service.cambiarUnidad('g-1', 'TIENDA', 'u-9', categoria);
      expect(de(llamadas, 'update')).toEqual([
        { unidad_negocio: 'TIENDA', categoria, updated_by: 'u-9' },
      ]);
    }
  });

  it('la misma categoría que ya tiene no se reescribe', async () => {
    const { service, llamadas } = armarCambio(FILA);
    await service.cambiarUnidad('g-1', 'TIENDA', 'u-9', 'OTRO');
    expect(de(llamadas, 'update')).toEqual([
      { unidad_negocio: 'TIENDA', updated_by: 'u-9' },
    ]);
  });

  it('con categoría, una de origen que no era de la tienda SÍ se mueve (queda con la nueva)', async () => {
    const { service, llamadas } = armarCambio({ ...FILA, categoria: 'COMIDA' });
    expect(
      await rechazo(service.cambiarUnidad('g-1', 'TIENDA', 'u-9', 'OTRO')),
    ).toBeNull();
    expect(de(llamadas, 'update')).toHaveLength(1);
  });

  it('combustible, nómina, fijos, comisiones… no se mueven ni reclasificando (409)', async () => {
    for (const categoria of ['GAS', 'NOMINA', 'FIJO', 'PERSONAL_DUENO']) {
      const { service, llamadas } = armarCambio({ ...FILA, categoria });
      expect(
        await rechazo(service.cambiarUnidad('g-1', 'TIENDA', 'u-9', 'OTRO')),
      ).toEqual({ status: 409, error: 'CATEGORIA_NO_SE_MUEVE' });
      expect(de(llamadas, 'update')).toHaveLength(0);
    }
  });

  it('una categoría de destino que no es de la tienda ⇒ 400 sin leer nada', async () => {
    const { service, llamadas } = armarCambio(FILA);
    expect(
      await rechazo(service.cambiarUnidad('g-1', 'TIENDA', 'u-9', 'FIJO')),
    ).toEqual({ status: 400, error: 'CATEGORIA_NO_ES_DE_TIENDA' });
    expect(llamadas).toHaveLength(0);
  });

  it('la categoría solo viaja hacia la tienda: de regreso ⇒ 400', async () => {
    const { service, llamadas } = armarCambio({
      ...FILA,
      unidad_negocio: 'TIENDA',
    });
    expect(
      await rechazo(service.cambiarUnidad('g-1', 'VUELATOUR', 'u-9', 'OTRO')),
    ).toEqual({ status: 400, error: 'CATEGORIA_SOLO_HACIA_TIENDA' });
    expect(llamadas).toHaveLength(0);
  });

  it('un gasto que YA es de la tienda se reclasifica (mercancía ⇄ gasto propio)', async () => {
    const { service, llamadas } = armarCambio({
      ...FILA,
      categoria: 'REFACCION',
      unidad_negocio: 'TIENDA',
    });
    await service.cambiarUnidad('g-1', 'TIENDA', 'u-9', 'PAQUETERIA');
    expect(de(llamadas, 'update')).toEqual([
      { unidad_negocio: 'TIENDA', categoria: 'PAQUETERIA', updated_by: 'u-9' },
    ]);
  });

  it('…salvo el pago de una compra: su tipo no se cambia aquí (409)', async () => {
    const { service, llamadas } = armarCambio({
      ...FILA,
      categoria: 'REFACCION',
      compra_id: 'c-22',
      unidad_negocio: 'TIENDA',
    });
    expect(
      await rechazo(service.cambiarUnidad('g-1', 'TIENDA', 'u-9', 'OTRO')),
    ).toEqual({ status: 409, error: 'GASTO_DE_COMPRA' });
    expect(de(llamadas, 'update')).toHaveLength(0);
  });

  it('repetir la misma unidad y la misma categoría no escribe (reintento)', async () => {
    const { service, llamadas, candado } = armarCambio({
      ...FILA,
      categoria: 'PAQUETERIA',
      unidad_negocio: 'TIENDA',
    });
    await service.cambiarUnidad('g-1', 'TIENDA', 'u-9', 'PAQUETERIA');
    expect(de(llamadas, 'update')).toHaveLength(0);
    expect(candado).not.toHaveBeenCalled();
  });

  it('un gasto REPARTIDO entre aviones no se mueve: sus partes siguen en los aviones (409)', async () => {
    const { service, llamadas } = armarCambio(FILA, [
      { gasto_id: 'g-1', aeronave_id: 'a-1', monto: 100 },
    ]);
    expect(
      await rechazo(service.cambiarUnidad('g-1', 'TIENDA', 'u-9')),
    ).toEqual({ status: 409, error: 'GASTO_REPARTIDO' });
    expect(de(llamadas, 'update')).toHaveLength(0);
  });
});

describe('un gasto de la tienda no vuelve a mezclarse (0.0.160)', () => {
  const DE_TIENDA = {
    id: 'g-1',
    categoria: 'OTRO',
    monto: 500,
    moneda: 'MXN',
    fecha_gasto: '2026-12-10',
    vuelo_id: null,
    aeronave_id: null,
    escala_id: null,
    unidad_negocio: 'TIENDA',
  };

  it('no se reparte entre aviones: 400 GASTO_DE_LA_TIENDA sin escribir', async () => {
    const { service, llamadas } = armar();
    jest.spyOn(service, 'findById').mockResolvedValue(DE_TIENDA as never);
    expect(
      await rechazo(
        service.putReparto('g-1', [{ aeronave_id: 'a-1', monto: 100 }], 'u-1'),
      ),
    ).toEqual({ status: 400, error: 'GASTO_DE_LA_TIENDA' });
    expect(de(llamadas, 'insert')).toHaveLength(0);
    expect(de(llamadas, 'update')).toHaveLength(0);
  });

  it('el PATCH general no lo pasa a una categoría que otro libro reparte solo (fijo, nómina, combustible)', async () => {
    for (const categoria of [
      CategoriaGasto.FIJO,
      CategoriaGasto.NOMINA,
      CategoriaGasto.GAS,
    ]) {
      const { service, llamadas } = armar();
      jest.spyOn(service, 'findById').mockResolvedValue(DE_TIENDA as never);
      expect(
        await rechazo(service.update('g-1', { categoria }, 'u-1', Rol.ADMIN)),
      ).toEqual({ status: 400, error: 'CATEGORIA_NO_ES_DE_TIENDA' });
      expect(de(llamadas, 'update')).toHaveLength(0);
    }
  });
});

describe('el PATCH general y la lista (invariante 153)', () => {
  it('el PATCH general NO cambia la unidad: 400 UNIDAD_POR_SU_RUTA sin tocar la BD', async () => {
    const { service, llamadas } = armar();
    expect(
      await rechazo(
        service.update('g-1', { unidad_negocio: 'TIENDA' }, 'u-1', Rol.ADMIN),
      ),
    ).toEqual({ status: 400, error: 'UNIDAD_POR_SU_RUTA' });
    expect(llamadas).toHaveLength(0);
  });

  it('`?unidad=` filtra la lista por la columna; sin él no se nombra', async () => {
    const con = armar();
    await con.service.list({ unidad: 'VUELATOUR' } as ListGastosQuery);
    expect(
      con.llamadas.some(
        (l) =>
          l.tabla === 'gasto' &&
          l.metodo === 'eq' &&
          l.args[0] === 'unidad_negocio' &&
          l.args[1] === 'VUELATOUR',
      ),
    ).toBe(true);

    const sin = armar();
    await sin.service.list({} as ListGastosQuery);
    expect(
      sin.llamadas.some(
        (l) => l.metodo === 'eq' && l.args[0] === 'unidad_negocio',
      ),
    ).toBe(false);
  });
});
