import { Logger } from '@nestjs/common';
import { CajaChicaService } from './caja-chica.service';
import type { SupabaseService } from '../supabase/supabase.service';
import { TipoMovimientoCaja } from './dto/caja-chica.dto';
import { hoyCancun } from '../../common/fecha-cancun.util';

// Sin la migración del cierre de mes ni la de «por pagar»: aquí se prueba la
// bitácora del fondo, no esos candados.
jest.mock('../../common/cierre-mes-disponible.util', () => ({
  ...jest.requireActual<Record<string, unknown>>(
    '../../common/cierre-mes-disponible.util',
  ),
  cierreMesDisponible: jest.fn(() => Promise.resolve(false)),
}));
jest.mock('../../common/por-pagar-disponible.util', () => ({
  ...jest.requireActual<Record<string, unknown>>(
    '../../common/por-pagar-disponible.util',
  ),
  porPagarDisponible: jest.fn(() => Promise.resolve(false)),
}));

/**
 * CERRAR / REABRIR UNA CAJA Y CAMBIAR EL MONTO DEL FONDO (23-dic-2026,
 * invariante 155). Pedidos de Marie (caja madre):
 *  · un piloto dado de baja que gastó todo su fondo: «si le doy reembolsar
 *    en mi caja, se me va a mover todo» ⇒ su caja se CIERRA (no se le
 *    repone) con una vista previa que dice qué pasa con cada peso;
 *  · «para aumento de fondo […] esos 2000 solo son de aumento de fondo y no
 *    de reembolso de gastos» ⇒ el cambio de monto queda en la bitácora y, si
 *    se entregó la diferencia, va como movimiento APARTE con su espejo.
 * Nada es transaccional (PostgREST): cada paso compensa lo anterior, y eso
 * es lo que más se prueba aquí.
 */
type Row = Record<string, unknown>;
type Tablas = Record<string, Row[]>;
interface Op {
  tabla: string;
  op: 'select' | 'insert' | 'update' | 'delete';
  valores: Row | null;
}

let secuencia = 0;

/**
 * Supabase falso con lectura, alta, edición y baja sobre tablas en memoria.
 * Imita dos reglas de la base que el servicio da por hechas: el espejo se va
 * con su movimiento de origen (`espejo_de_id … on delete cascade`) y un
 * renglón de la bitácora NO se puede borrar mientras un movimiento lo cite
 * (`cambio_fondo_id` sin `on delete`).
 */
function fakeSupabase(db: Tablas, falla?: (op: Op) => string | null) {
  const ops: Op[] = [];
  const definidos = (fila: Row) =>
    Object.fromEntries(Object.entries(fila).filter(([, v]) => v !== undefined));
  const conEmbeds = (tabla: string, r: Row): Row => {
    if (tabla === 'caja_chica_movimiento') {
      const c = (db.caja_chica_fondo_cambio ?? []).find(
        (x) => x.id === r.cambio_fondo_id,
      );
      return { ...r, cambio: c ? { motivo: c.motivo } : null };
    }
    if (tabla === 'caja_chica_fondo_cambio') {
      const u = (db.usuario ?? []).find((x) => x.id === r.created_by);
      const f = (db.caja_chica_fondo ?? []).find((x) => x.id === r.fondo_id);
      return {
        ...r,
        creador: u ? { nombre: u.nombre } : null,
        fondo: f ? { usuario: f.usuario } : null,
      };
    }
    return r;
  };
  const service = {
    from(tabla: string) {
      const op: Op = { tabla, op: 'select', valores: null };
      ops.push(op);
      const filtros: Array<(r: Row) => boolean> = [];
      const ejecutar = (unico: boolean) => {
        const motivo = falla?.(op);
        if (motivo) return { data: null, error: { message: motivo } };
        const filas = (db[tabla] ??= []);
        if (op.op === 'insert') {
          secuencia += 1;
          const fila: Row = {
            id: `${tabla}-${secuencia}`,
            created_at: `2026-12-23T15:00:${String(secuencia % 60).padStart(2, '0')}.${String(secuencia).padStart(3, '0')}+00:00`,
            ...(tabla === 'caja_chica_movimiento'
              ? { espejo_de_id: null, cambio_fondo_id: null }
              : {}),
            ...definidos(op.valores ?? {}),
          };
          filas.push(fila);
          return { data: unico ? fila : [fila], error: null };
        }
        const coinciden = filas.filter((r) => filtros.every((f) => f(r)));
        if (op.op === 'update') {
          for (const r of coinciden)
            Object.assign(r, definidos(op.valores ?? {}));
        }
        if (op.op === 'delete') {
          const ids = new Set(coinciden.map((r) => r.id));
          if (
            tabla === 'caja_chica_fondo_cambio' &&
            (db.caja_chica_movimiento ?? []).some((m) =>
              ids.has(m.cambio_fondo_id),
            )
          ) {
            return {
              data: null,
              error: {
                message: 'violates foreign key constraint',
                code: '23503',
              },
            };
          }
          const borrar = (t: string, cond: (r: Row) => boolean) => {
            const arr = db[t] ?? [];
            for (let i = arr.length - 1; i >= 0; i--) {
              if (cond(arr[i])) arr.splice(i, 1);
            }
          };
          borrar(tabla, (r) => ids.has(r.id));
          if (tabla === 'caja_chica_movimiento') {
            borrar(tabla, (r) => ids.has(r.espejo_de_id));
          }
        }
        const salida = coinciden.map((r) => conEmbeds(tabla, r));
        return {
          data: unico ? (salida[0] ?? null) : salida,
          error: null,
          count: salida.length,
        };
      };
      const api: Record<string, unknown> = {
        select: () => api,
        insert(fila: Row) {
          op.op = 'insert';
          op.valores = fila;
          return api;
        },
        update(fila: Row) {
          op.op = 'update';
          op.valores = fila;
          return api;
        },
        delete() {
          op.op = 'delete';
          return api;
        },
        eq(col: string, val: unknown) {
          filtros.push((r) => r[col] === val);
          return api;
        },
        in(col: string, vals: unknown[]) {
          filtros.push((r) => vals.includes(r[col]));
          return api;
        },
        is(col: string, val: unknown) {
          filtros.push((r) => (r[col] ?? null) === val);
          return api;
        },
        limit: () => api,
        order: () => api,
        range: () => api,
        maybeSingle: () => Promise.resolve(ejecutar(true)),
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
          Promise.resolve(ejecutar(false)).then(res, rej),
      };
      return api;
    },
  };
  return { supabase: { service } as unknown as SupabaseService, ops };
}

const MARY = 'f-mary';
const SAAB = 'f-saab';
const GREG = 'f-greg';
const LUIS = 'f-luis';
const DEBE = 'f-debe';
const ACUM = 'f-acum';
const VIEJA = 'f-vieja';
const MARIE = 'u-marie';

const usuario = (id: string, nombre: string, estado = 'ACTIVO'): Row => ({
  id,
  nombre,
  estado,
  tiene_fondo_caja: true,
});
const fondo = (
  id: string,
  u: Row,
  monto: number | null,
  extra: Row = {},
): Row => ({
  id,
  usuario_id: u.id,
  moneda: 'MXN',
  activo: true,
  es_acumulada: false,
  monto_fondo: monto,
  fondo_origen_id: MARY,
  notas: null,
  usuario: {
    nombre: u.nombre,
    email: `${String(u.id)}@x.mx`,
    rol: 'PILOTO',
    estado: u.estado,
  },
  ...extra,
});
const mov = (
  id: string,
  fondoId: string,
  tipo: string,
  monto: number,
  fecha: string,
  extra: Row = {},
): Row => ({
  id,
  fondo_id: fondoId,
  tipo,
  monto: monto.toFixed(2),
  moneda: 'MXN',
  fecha,
  autorizado_por: null,
  referencia: null,
  notas: null,
  registrado_por: MARIE,
  espejo_de_id: null,
  cambio_fondo_id: null,
  created_at: `${fecha}T15:00:00+00:00`,
  ...extra,
});
const gasto = (id: string, u: string, monto: number, fecha: string): Row => ({
  id,
  monto,
  moneda: 'MXN',
  fecha_gasto: fecha,
  categoria: 'TAXI',
  lugar: 'CUN',
  notas: null,
  vuelo_id: null,
  medio_pago: 'EFECTIVO',
  usuario_captura_id: u,
  created_at: `${fecha}T18:00:00+00:00`,
  vuelo: null,
});

function mundo(): Tablas {
  const uMary = usuario('u-mary', 'Mary Cruz');
  const uSaab = usuario('u-saab', 'Alexander Saab', 'INACTIVO');
  const uGreg = usuario('u-greg', 'Gregorio Jurado');
  const uLuis = usuario('u-luis', 'Luis Caceres', 'INACTIVO');
  const uDebe = usuario('u-debe', 'Nelson Hau');
  const uAcum = usuario('u-acum', 'Jimmy Chi');
  const uVieja = usuario('u-vieja', 'Itzi');
  return {
    usuario: [
      uMary,
      uSaab,
      uGreg,
      uLuis,
      uDebe,
      uAcum,
      uVieja,
      usuario(MARIE, 'Marie Altamirano'),
    ],
    caja_chica_fondo: [
      fondo(MARY, uMary, 40000, { fondo_origen_id: null }),
      // Dado de baja, gastó TODO su fondo: saldo $0.00, por reponer $4,000.
      fondo(SAAB, uSaab, 4000),
      // Activo: fondo de 5,000, conserva 3,800.
      fondo(GREG, uGreg, 5000),
      // Dado de baja, SIN caja madre, el libro dice que conserva 7,599.
      fondo(LUIS, uLuis, 2000, { fondo_origen_id: null }),
      // Gastó de más: la empresa le debe 300.
      fondo(DEBE, uDebe, 1000),
      fondo(ACUM, uAcum, 1500, { es_acumulada: true }),
      // Cerrada antes de que existiera la bitácora.
      fondo(VIEJA, uVieja, 1000, { activo: false, fondo_origen_id: null }),
    ],
    caja_chica_movimiento: [
      mov('r-mary', MARY, 'REPOSICION', 40000, '2026-12-01'),
      mov('r-saab', SAAB, 'REPOSICION', 4000, '2026-12-02'),
      mov('e-saab', MARY, 'REINTEGRO', 4000, '2026-12-02', {
        espejo_de_id: 'r-saab',
        referencia: 'Fondeo a Alexander Saab',
      }),
      mov('r-greg', GREG, 'REPOSICION', 5000, '2026-12-02'),
      mov('e-greg', MARY, 'REINTEGRO', 5000, '2026-12-02', {
        espejo_de_id: 'r-greg',
        referencia: 'Fondeo a Gregorio Jurado',
      }),
      mov('r-luis', LUIS, 'REPOSICION', 9599, '2026-11-01'),
      mov('r-debe', DEBE, 'REPOSICION', 1000, '2026-12-02'),
    ],
    gasto: [
      gasto('g-saab-1', 'u-saab', 2500, '2026-12-10'),
      gasto('g-saab-2', 'u-saab', 1500, '2026-12-14'),
      gasto('g-greg', 'u-greg', 1200, '2026-12-12'),
      gasto('g-luis', 'u-luis', 2000, '2026-11-15'),
      gasto('g-debe', 'u-debe', 1300, '2026-12-12'),
    ],
    caja_chica_fondo_cambio: [],
  };
}

function servicio(db: Tablas, falla?: (op: Op) => string | null) {
  const { supabase, ops } = fakeSupabase(db, falla);
  return { svc: new CajaChicaService(supabase), ops, db };
}

const fondoDe = (db: Tablas, id: string) =>
  db.caja_chica_fondo.find((f) => f.id === id)!;
const movsDe = (db: Tablas, fondoId: string) =>
  db.caja_chica_movimiento.filter((m) => m.fondo_id === fondoId);
const codigo = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    const r = (e as { getResponse?: () => unknown }).getResponse?.();
    return {
      status: (e as { getStatus?: () => number }).getStatus?.(),
      error: (r as { error?: unknown } | undefined)?.error,
      message: (e as Error).message,
    };
  }
  return { status: 200, error: null, message: '' };
};

beforeAll(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterAll(() => jest.restoreAllMocks());

describe('cerrar una caja: vista previa', () => {
  it('piloto dado de baja que gastó todo (Saab): se puede cerrar, sin efectivo que devolver', async () => {
    const { svc } = servicio(mundo());
    expect(await svc.previewCierre(SAAB)).toEqual({
      fondo_id: SAAB,
      usuario_id: 'u-saab',
      nombre: 'Alexander Saab',
      moneda: 'MXN',
      activo: true,
      es_acumulada: false,
      monto_fondo: 4000,
      saldo_libro: 0,
      efectivo_en_caja: 0,
      se_le_debe: 0,
      por_reponer: 4000,
      gastos_pendientes: { n: 2, total: 4000 },
      usuario_inactivo: true,
      caja_madre: { fondo_id: MARY, nombre: 'Mary Cruz' },
      puede_cerrar: true,
      codigo_bloqueo: null,
      motivo_bloqueo: null,
    });
  });

  it('dice cuánto efectivo conserva (Gregorio) y cuánto se le debe (Nelson)', async () => {
    const { svc } = servicio(mundo());
    const greg = await svc.previewCierre(GREG);
    expect(greg.efectivo_en_caja).toBe(3800);
    expect(greg.por_reponer).toBe(1200);
    expect(greg.puede_cerrar).toBe(true);
    const debe = await svc.previewCierre(DEBE);
    expect(debe.saldo_libro).toBe(-300);
    expect(debe.se_le_debe).toBe(300);
    expect(debe.efectivo_en_caja).toBe(0);
    expect(debe.puede_cerrar).toBe(false);
    expect(debe.codigo_bloqueo).toBe('CAJA_CON_SALDO_A_FAVOR');
    expect(debe.motivo_bloqueo).toContain('$300.00');
  });

  it('una caja que fondea otras, o ya cerrada, no se puede cerrar', async () => {
    const { svc } = servicio(mundo());
    expect((await svc.previewCierre(MARY)).codigo_bloqueo).toBe(
      'CAJA_FONDEA_OTRAS',
    );
    expect((await svc.previewCierre(VIEJA)).codigo_bloqueo).toBe(
      'CAJA_YA_CERRADA',
    );
  });
});

describe('cerrarFondo', () => {
  it('Saab (saldo $0): cierra sin mover un peso y lo deja en la bitácora', async () => {
    const { svc, db } = servicio(mundo());
    const antes = db.caja_chica_movimiento.length;
    const r = (await svc.cerrarFondo(SAAB, { notas: 'Baja' }, MARIE)) as Row;
    expect(fondoDe(db, SAAB).activo).toBe(false);
    expect(db.usuario.find((u) => u.id === 'u-saab')!.tiene_fondo_caja).toBe(
      false,
    );
    expect(db.caja_chica_movimiento).toHaveLength(antes);
    expect(db.caja_chica_fondo_cambio).toEqual([
      expect.objectContaining({
        fondo_id: SAAB,
        motivo: 'CIERRE',
        fecha: hoyCancun(),
        monto_anterior: 4000,
        monto_nuevo: null,
        // La madre de ESE momento: ancla su efectivo esperado.
        fondo_origen_id: MARY,
        notas: 'Baja',
        created_by: MARIE,
      }),
    ]);
    expect(r.activo).toBe(false);
    expect(r.movimiento_id).toBeNull();
    expect(r.resumen_cierre).toEqual({
      fecha: hoyCancun(),
      efectivo_devuelto: 0,
      saldo_pendiente: 0,
      por_reponer: 4000,
      gastos_pendientes: { n: 2, total: 4000 },
      caja_madre: { fondo_id: MARY, nombre: 'Mary Cruz' },
    });
  });

  it('con efectivo y SIN decir si lo devolvió ⇒ 409 CAJA_CON_EFECTIVO y nada escrito', async () => {
    const { svc, db } = servicio(mundo());
    const r = await codigo(svc.cerrarFondo(GREG, {}, MARIE));
    expect(r.status).toBe(409);
    expect(r.error).toBe('CAJA_CON_EFECTIVO');
    expect(r.message).toContain('$3,800.00');
    expect(fondoDe(db, GREG).activo).toBe(true);
    expect(db.caja_chica_fondo_cambio).toEqual([]);
  });

  it('«sí lo devolvió»: la devolución se registra sola, con su espejo en la caja madre', async () => {
    const { svc, db } = servicio(mundo());
    const r = (await svc.cerrarFondo(
      GREG,
      { efectivo_devuelto: true },
      MARIE,
    )) as Row;
    const cambioId = db.caja_chica_fondo_cambio[0].id;
    const ajuste = movsDe(db, GREG).find((m) => m.tipo === 'AJUSTE')!;
    expect(ajuste).toEqual(
      expect.objectContaining({
        monto: -3800,
        fecha: hoyCancun(),
        cambio_fondo_id: cambioId,
        espejo_de_id: null,
        referencia: 'Devolución por cierre de caja',
        registrado_por: MARIE,
      }),
    );
    const espejo = movsDe(db, MARY).find((m) => m.espejo_de_id === ajuste.id)!;
    expect(espejo).toEqual(
      expect.objectContaining({
        tipo: 'AJUSTE',
        monto: 3800,
        fecha: hoyCancun(),
        cambio_fondo_id: cambioId,
        referencia: 'Devolución por cierre de la caja de Gregorio Jurado',
      }),
    );
    expect(r.movimiento_id).toBe(ajuste.id);
    expect((r.resumen_cierre as Row).efectivo_devuelto).toBe(3800);
    expect((r.resumen_cierre as Row).saldo_pendiente).toBe(0);
    expect(fondoDe(db, GREG).activo).toBe(false);
    // El libro de la caja cerrada queda en cero.
    const previa = await svc.previewCierre(GREG);
    expect(previa.saldo_libro).toBe(0);
    expect(previa.codigo_bloqueo).toBe('CAJA_YA_CERRADA');
  });

  it('«no lo ha devuelto»: cierra sin movimiento y el saldo queda a la vista', async () => {
    const { svc, db } = servicio(mundo());
    const antes = db.caja_chica_movimiento.length;
    const r = (await svc.cerrarFondo(
      GREG,
      { efectivo_devuelto: false },
      MARIE,
    )) as Row;
    expect(db.caja_chica_movimiento).toHaveLength(antes);
    expect(fondoDe(db, GREG).activo).toBe(false);
    expect((r.resumen_cierre as Row).efectivo_devuelto).toBe(0);
    expect((r.resumen_cierre as Row).saldo_pendiente).toBe(3800);
  });

  it('sin caja madre (Luis): la devolución no lleva espejo', async () => {
    const { svc, db } = servicio(mundo());
    await svc.cerrarFondo(LUIS, { efectivo_devuelto: true }, MARIE);
    const ajuste = movsDe(db, LUIS).find((m) => m.tipo === 'AJUSTE')!;
    expect(ajuste.monto).toBe(-7599);
    expect(
      db.caja_chica_movimiento.filter((m) => m.espejo_de_id === ajuste.id),
    ).toEqual([]);
    expect(db.caja_chica_fondo_cambio[0].fondo_origen_id).toBeNull();
  });

  it('a quien se le debe primero se le repone ⇒ 409 CAJA_CON_SALDO_A_FAVOR', async () => {
    const { svc, db } = servicio(mundo());
    const r = await codigo(
      svc.cerrarFondo(DEBE, { efectivo_devuelto: true }, MARIE),
    );
    expect(r.status).toBe(409);
    expect(r.error).toBe('CAJA_CON_SALDO_A_FAVOR');
    expect(fondoDe(db, DEBE).activo).toBe(true);
    expect(db.caja_chica_fondo_cambio).toEqual([]);
  });

  it('caja que fondea otras ⇒ 409 CAJA_FONDEA_OTRAS; ya cerrada ⇒ 409 CAJA_YA_CERRADA', async () => {
    const { svc } = servicio(mundo());
    expect((await codigo(svc.cerrarFondo(MARY, {}, MARIE))).error).toBe(
      'CAJA_FONDEA_OTRAS',
    );
    expect((await codigo(svc.cerrarFondo(VIEJA, {}, MARIE))).error).toBe(
      'CAJA_YA_CERRADA',
    );
  });

  it('fecha a futuro ⇒ 400', async () => {
    const { svc } = servicio(mundo());
    const r = await codigo(
      svc.cerrarFondo(SAAB, { fecha: '2099-01-01' }, MARIE),
    );
    expect(r.status).toBe(400);
  });

  it('COMPENSA si el espejo no se puede escribir: ni devolución, ni bitácora, ni cierre', async () => {
    const db = mundo();
    const antes = db.caja_chica_movimiento.length;
    const { svc } = servicio(db, (op) =>
      op.op === 'insert' &&
      op.tabla === 'caja_chica_movimiento' &&
      op.valores?.espejo_de_id
        ? 'caída'
        : null,
    );
    const r = await codigo(
      svc.cerrarFondo(GREG, { efectivo_devuelto: true }, MARIE),
    );
    expect(r.message).toContain('No se pudo registrar el espejo');
    expect(db.caja_chica_movimiento).toHaveLength(antes);
    expect(db.caja_chica_fondo_cambio).toEqual([]);
    expect(fondoDe(db, GREG).activo).toBe(true);
  });

  it('COMPENSA si la caja no se puede marcar cerrada: se retiran devolución, espejo y bitácora', async () => {
    const db = mundo();
    const antes = db.caja_chica_movimiento.length;
    const { svc } = servicio(db, (op) =>
      op.op === 'update' &&
      op.tabla === 'caja_chica_fondo' &&
      op.valores?.activo === false
        ? 'caída'
        : null,
    );
    const r = await codigo(
      svc.cerrarFondo(GREG, { efectivo_devuelto: true }, MARIE),
    );
    expect(r.message).toBe('caída');
    expect(db.caja_chica_movimiento).toHaveLength(antes);
    expect(db.caja_chica_fondo_cambio).toEqual([]);
    expect(fondoDe(db, GREG).activo).toBe(true);
  });
});

describe('reabrirFondo', () => {
  it('usuario dado de baja ⇒ 409 USUARIO_DADO_DE_BAJA', async () => {
    const { svc, db } = servicio(mundo());
    await svc.cerrarFondo(SAAB, {}, MARIE);
    const r = await codigo(svc.reabrirFondo(SAAB, {}, MARIE));
    expect(r.status).toBe(409);
    expect(r.error).toBe('USUARIO_DADO_DE_BAJA');
    expect(fondoDe(db, SAAB).activo).toBe(false);
  });

  it('reabre, lo anota y NO deshace la devolución del cierre', async () => {
    const { svc, db } = servicio(mundo());
    await svc.cerrarFondo(GREG, { efectivo_devuelto: true }, MARIE);
    const movs = db.caja_chica_movimiento.length;
    const r = (await svc.reabrirFondo(
      GREG,
      { notas: 'Regresó' },
      MARIE,
    )) as Row;
    expect(r.activo).toBe(true);
    expect(fondoDe(db, GREG).activo).toBe(true);
    expect(db.usuario.find((u) => u.id === 'u-greg')!.tiene_fondo_caja).toBe(
      true,
    );
    expect(db.caja_chica_movimiento).toHaveLength(movs);
    expect(db.caja_chica_fondo_cambio.map((c) => c.motivo)).toEqual([
      'CIERRE',
      'REAPERTURA',
    ]);
    expect(db.caja_chica_fondo_cambio[1]).toEqual(
      expect.objectContaining({
        monto_anterior: null,
        monto_nuevo: 5000,
        fondo_origen_id: MARY,
        notas: 'Regresó',
      }),
    );
  });

  it('ya abierta ⇒ 409 CAJA_YA_ABIERTA', async () => {
    const { svc } = servicio(mundo());
    expect((await codigo(svc.reabrirFondo(GREG, {}, MARIE))).error).toBe(
      'CAJA_YA_ABIERTA',
    );
  });
});

describe('cambiarMontoFondo', () => {
  it('sin entrega: cambia el monto y deja «de cuánto a cuánto» en la bitácora', async () => {
    const { svc, db } = servicio(mundo());
    const antes = db.caja_chica_movimiento.length;
    const r = (await svc.cambiarMontoFondo(
      GREG,
      { monto_fondo: 7000 },
      MARIE,
    )) as Row;
    expect(fondoDe(db, GREG).monto_fondo).toBe(7000);
    expect(db.caja_chica_movimiento).toHaveLength(antes);
    expect(db.caja_chica_fondo_cambio).toEqual([
      expect.objectContaining({
        fondo_id: GREG,
        motivo: 'CAMBIO_MONTO',
        fecha: hoyCancun(),
        monto_anterior: 5000,
        monto_nuevo: 7000,
        fondo_origen_id: MARY,
      }),
    ]);
    expect(r.monto_fondo).toBe(7000);
    expect(r.movimiento_id).toBeNull();
    expect(r.cambio).toEqual({
      id: db.caja_chica_fondo_cambio[0].id,
      fecha: hoyCancun(),
      monto_anterior: 5000,
      monto_nuevo: 7000,
      diferencia: 2000,
    });
  });

  it('AUMENTO con la entrega: movimiento APARTE en la caja y su espejo en la madre', async () => {
    const { svc, db } = servicio(mundo());
    const r = (await svc.cambiarMontoFondo(
      GREG,
      { monto_fondo: 7000, entregado: true },
      MARIE,
    )) as Row;
    const cambioId = db.caja_chica_fondo_cambio[0].id;
    const ajuste = movsDe(db, GREG).find((m) => m.tipo === 'AJUSTE')!;
    expect(ajuste).toEqual(
      expect.objectContaining({
        monto: 2000,
        cambio_fondo_id: cambioId,
        referencia: 'Aumento de fondo: de $5,000.00 a $7,000.00',
      }),
    );
    expect(movsDe(db, MARY).find((m) => m.espejo_de_id === ajuste.id)).toEqual(
      expect.objectContaining({
        tipo: 'AJUSTE',
        monto: -2000,
        cambio_fondo_id: cambioId,
        referencia: 'Aumento de fondo a Gregorio Jurado',
      }),
    );
    expect(r.movimiento_id).toBe(ajuste.id);
  });

  it('REDUCCIÓN con la devolución: signos contrarios', async () => {
    const { svc, db } = servicio(mundo());
    await svc.cambiarMontoFondo(
      GREG,
      { monto_fondo: 3000, entregado: true },
      MARIE,
    );
    const ajuste = movsDe(db, GREG).find((m) => m.tipo === 'AJUSTE')!;
    expect(ajuste.monto).toBe(-2000);
    expect(ajuste.referencia).toBe(
      'Reducción de fondo: de $5,000.00 a $3,000.00',
    );
    const espejo = movsDe(db, MARY).find((m) => m.espejo_de_id === ajuste.id)!;
    expect(espejo.monto).toBe(2000);
    expect(espejo.referencia).toBe('Reducción de fondo de Gregorio Jurado');
  });

  it('mismo monto: no escribe nada; con «entregado» ⇒ 400', async () => {
    const { svc, db } = servicio(mundo());
    const r = (await svc.cambiarMontoFondo(
      GREG,
      { monto_fondo: 5000 },
      MARIE,
    )) as Row;
    expect(r.cambio).toBeNull();
    expect(db.caja_chica_fondo_cambio).toEqual([]);
    expect(
      (
        await codigo(
          svc.cambiarMontoFondo(
            GREG,
            { monto_fondo: 5000, entregado: true },
            MARIE,
          ),
        )
      ).status,
    ).toBe(400);
  });

  it('candados: caja cerrada, caja acumulada con entrega, fecha a futuro y fecha anterior al último cambio', async () => {
    const { svc, db } = servicio(mundo());
    expect(
      (await codigo(svc.cambiarMontoFondo(VIEJA, { monto_fondo: 2000 }, MARIE)))
        .error,
    ).toBe('CAJA_CERRADA');
    expect(
      (
        await codigo(
          svc.cambiarMontoFondo(
            ACUM,
            { monto_fondo: 2500, entregado: true },
            MARIE,
          ),
        )
      ).error,
    ).toBe('ENTREGA_NO_APLICA');
    expect(
      (
        await codigo(
          svc.cambiarMontoFondo(
            GREG,
            { monto_fondo: 7000, fecha: '2099-01-01' },
            MARIE,
          ),
        )
      ).status,
    ).toBe(400);
    await svc.cambiarMontoFondo(GREG, { monto_fondo: 7000 }, MARIE);
    const r = await codigo(
      svc.cambiarMontoFondo(
        GREG,
        { monto_fondo: 8000, fecha: '2020-01-01' },
        MARIE,
      ),
    );
    expect(r.status).toBe(400);
    expect(r.message).toContain('fecha posterior');
    expect(fondoDe(db, GREG).monto_fondo).toBe(7000);
    expect(db.caja_chica_fondo_cambio).toHaveLength(1);
  });

  it('COMPENSA si el espejo de la entrega falla: el fondo vuelve a su monto y no queda rastro', async () => {
    const db = mundo();
    const antes = db.caja_chica_movimiento.length;
    const { svc } = servicio(db, (op) =>
      op.op === 'insert' &&
      op.tabla === 'caja_chica_movimiento' &&
      op.valores?.espejo_de_id
        ? 'caída'
        : null,
    );
    const r = await codigo(
      svc.cambiarMontoFondo(
        GREG,
        { monto_fondo: 7000, entregado: true },
        MARIE,
      ),
    );
    expect(r.message).toContain('No se pudo registrar el espejo');
    expect(fondoDe(db, GREG).monto_fondo).toBe(5000);
    expect(db.caja_chica_movimiento).toHaveLength(antes);
    expect(db.caja_chica_fondo_cambio).toEqual([]);
  });

  it('COMPENSA si el monto no se puede guardar: la bitácora no afirma un cambio que no pasó', async () => {
    const db = mundo();
    const { svc } = servicio(db, (op) =>
      op.op === 'update' &&
      op.tabla === 'caja_chica_fondo' &&
      op.valores?.monto_fondo === 7000
        ? 'caída'
        : null,
    );
    await codigo(svc.cambiarMontoFondo(GREG, { monto_fondo: 7000 }, MARIE));
    expect(fondoDe(db, GREG).monto_fondo).toBe(5000);
    expect(db.caja_chica_fondo_cambio).toEqual([]);
  });
});

describe('movimientos: caja cerrada y ajustes que nacieron de la bitácora', () => {
  it('una caja CERRADA no se mueve ⇒ 409 CAJA_CERRADA al registrar, corregir o eliminar', async () => {
    const { svc } = servicio(mundo());
    await svc.cerrarFondo(SAAB, {}, MARIE);
    const alta = await codigo(
      svc.createMovimiento(
        SAAB,
        { tipo: TipoMovimientoCaja.REPOSICION, monto: 4000 },
        MARIE,
      ),
    );
    expect(alta.status).toBe(409);
    expect(alta.error).toBe('CAJA_CERRADA');
    expect(
      (await codigo(svc.updateMovimiento('r-saab', { notas: 'x' }, MARIE)))
        .error,
    ).toBe('CAJA_CERRADA');
    expect((await codigo(svc.removeMovimiento('r-saab'))).error).toBe(
      'CAJA_CERRADA',
    );
  });

  it('el ajuste de un aumento de fondo: el monto no se corrige a mano; la fecha sí y el espejo la sigue', async () => {
    const { svc, db } = servicio(mundo());
    await svc.cambiarMontoFondo(
      GREG,
      { monto_fondo: 7000, entregado: true },
      MARIE,
    );
    const ajuste = movsDe(db, GREG).find((m) => m.tipo === 'AJUSTE')!;
    const id = ajuste.id as string;
    const r = await codigo(svc.updateMovimiento(id, { monto: 1500 }, MARIE));
    expect(r.status).toBe(409);
    expect(r.error).toBe('MOVIMIENTO_DE_CAMBIO_DE_FONDO');
    expect(ajuste.monto).toBe(2000);

    await svc.updateMovimiento(id, { fecha: '2026-12-20', notas: 'ok' }, MARIE);
    const espejo = movsDe(db, MARY).find((m) => m.espejo_de_id === id)!;
    expect(ajuste.fecha).toBe('2026-12-20');
    expect(espejo.fecha).toBe('2026-12-20');
    expect(espejo.monto).toBe(-2000);
    expect(espejo.tipo).toBe('AJUSTE');
  });

  it('eliminar ese ajuste se lleva su espejo; el cambio de monto sigue en la bitácora', async () => {
    const { svc, db } = servicio(mundo());
    await svc.cambiarMontoFondo(
      GREG,
      { monto_fondo: 7000, entregado: true },
      MARIE,
    );
    const id = movsDe(db, GREG).find((m) => m.tipo === 'AJUSTE')!.id as string;
    await svc.removeMovimiento(id);
    expect(db.caja_chica_movimiento.some((m) => m.id === id)).toBe(false);
    expect(db.caja_chica_movimiento.some((m) => m.espejo_de_id === id)).toBe(
      false,
    );
    expect(db.caja_chica_fondo_cambio).toHaveLength(1);
    expect(fondoDe(db, GREG).monto_fondo).toBe(7000);
  });
});

describe('PATCH de siempre (panel anterior): monto y estado pasan por la bitácora', () => {
  it('monto_fondo ⇒ renglón CAMBIO_MONTO, sin movimiento', async () => {
    const { svc, db } = servicio(mundo());
    const antes = db.caja_chica_movimiento.length;
    const r = (await svc.updateFondo(
      GREG,
      { monto_fondo: 7000 },
      MARIE,
    )) as Row;
    expect(r.monto_fondo).toBe(7000);
    expect(db.caja_chica_fondo_cambio.map((c) => c.motivo)).toEqual([
      'CAMBIO_MONTO',
    ]);
    expect(db.caja_chica_movimiento).toHaveLength(antes);
  });

  it('el mismo monto y otros campos: sin bitácora', async () => {
    const { svc, db } = servicio(mundo());
    await svc.updateFondo(GREG, { monto_fondo: 5000, notas: 'nota' }, MARIE);
    expect(fondoDe(db, GREG).notas).toBe('nota');
    expect(db.caja_chica_fondo_cambio).toEqual([]);
  });

  it('activo:false con efectivo ⇒ 409 CAJA_CON_EFECTIVO (ya no se cierra a ciegas); sin efectivo, cierra', async () => {
    const { svc, db } = servicio(mundo());
    expect(
      (await codigo(svc.updateFondo(GREG, { activo: false }, MARIE))).error,
    ).toBe('CAJA_CON_EFECTIVO');
    expect(fondoDe(db, GREG).activo).toBe(true);
    await svc.updateFondo(SAAB, { activo: false }, MARIE);
    expect(fondoDe(db, SAAB).activo).toBe(false);
    expect(db.caja_chica_fondo_cambio.map((c) => c.motivo)).toEqual(['CIERRE']);
  });

  it('activo:true sobre una caja cerrada ⇒ reapertura anotada', async () => {
    const { svc, db } = servicio(mundo());
    await svc.updateFondo(VIEJA, { activo: true }, MARIE);
    expect(fondoDe(db, VIEJA).activo).toBe(true);
    expect(db.caja_chica_fondo_cambio.map((c) => c.motivo)).toEqual([
      'REAPERTURA',
    ]);
  });
});

describe('lecturas', () => {
  type Fila = Row & { id: string; origen: string; tipo: string };
  const historialDe = (d: unknown) => (d as { historial: Fila[] }).historial;

  it('detalle de la caja: el cambio de fondo es un renglón sin dinero y su entrega va nombrada', async () => {
    const { svc, db } = servicio(mundo());
    await svc.cambiarMontoFondo(
      GREG,
      { monto_fondo: 7000, entregado: true, notas: 'Autorizó Diego' },
      MARIE,
    );
    const cambioId = db.caja_chica_fondo_cambio[0].id;
    const h = historialDe(await svc.getFondoDetail(GREG));
    // Más reciente primero: entrega, cambio, gasto, reposición.
    expect(h.map((f) => f.tipo)).toEqual([
      'AJUSTE',
      'CAMBIO_FONDO',
      'GASTO',
      'REPOSICION',
    ]);
    expect(h[1]).toEqual(
      expect.objectContaining({
        id: cambioId,
        origen: 'fondo',
        monto: 0,
        etiqueta: 'Aumento de fondo',
        descripcion: 'De $5,000.00 a $7,000.00 · Autorizó Diego',
        fondo_anterior: 5000,
        fondo_nuevo: 7000,
        saldo: 3800,
        por_reponer: 3200,
      }),
    );
    expect(h[0]).toEqual(
      expect.objectContaining({
        origen: 'caja',
        monto: 2000,
        etiqueta: 'Entrega del aumento de fondo',
        cambio_fondo_id: cambioId,
        saldo: 5800,
        // Lo pendiente vuelve a ser solo el gasto.
        por_reponer: 1200,
      }),
    );
    // Los renglones de siempre no ganan llaves.
    expect(Object.keys(h[3])).not.toContain('etiqueta');
    expect(Object.keys(h[3])).not.toContain('cambio_fondo_id');
  });

  it('detalle de la caja MADRE: el espejo va nombrado y el cuadre no brinca', async () => {
    const { svc } = servicio(mundo());
    const resumen = async () =>
      (
        (await svc.getFondoDetail(MARY)) as unknown as {
          resumen_madre: Record<string, number>;
        }
      ).resumen_madre;
    const antes = await resumen();
    await svc.cambiarMontoFondo(
      GREG,
      { monto_fondo: 7000, entregado: true },
      MARIE,
    );
    await svc.cerrarFondo(SAAB, {}, MARIE);
    const d = await svc.getFondoDetail(MARY);
    const espejo = historialDe(d).find((f) => f.tipo === 'AJUSTE')!;
    expect(espejo.etiqueta).toBe('Entrega por aumento de fondo');
    expect(espejo.monto).toBe(-2000);
    const despues = await resumen();
    // Gregorio +2,000 de fondo (−2,000 al propio) y Saab cerrada (+4,000).
    expect(despues.cambio_fondo_propio).toBe(2000);
    expect(despues.fondo_propio).toBe(antes.fondo_propio + 2000);
    expect(despues.efectivo_libro).toBe(antes.efectivo_libro - 2000);
    expect(despues.diferencia).toBe(antes.diferencia);
    // Los $4,000 de Saab dejan de esperarse de él y se piden a la empresa.
    expect(despues.por_solicitar).toBe(antes.por_solicitar + 4000);
  });

  it('detalle de una caja CERRADA: cuándo y quién; cerrada antes de la bitácora ⇒ null', async () => {
    const { svc } = servicio(mundo());
    await svc.cerrarFondo(SAAB, { notas: 'Baja del piloto' }, MARIE);
    const d = (await svc.getFondoDetail(SAAB)) as unknown as Row;
    expect(d.cierre).toEqual({
      fecha: hoyCancun(),
      por_nombre: 'Marie Altamirano',
      notas: 'Baja del piloto',
    });
    const vieja = (await svc.getFondoDetail(VIEJA)) as unknown as Row;
    expect(vieja.cierre).toBeNull();
    const abierta = (await svc.getFondoDetail(GREG)) as unknown as Row;
    expect(Object.keys(abierta)).not.toContain('cierre');
  });

  it('lista: cuántas cerradas hay, y la lista de cerradas dice cuándo y quién', async () => {
    const { svc } = servicio(mundo());
    await svc.cerrarFondo(SAAB, {}, MARIE);
    const abiertas = (await svc.listFondos({
      limit: 50,
      offset: 0,
    })) as unknown as { data: Row[]; cerradas?: number };
    expect(abiertas.cerradas).toBe(2);
    expect(abiertas.data.map((f) => f.id)).not.toContain(SAAB);
    expect(Object.keys(abiertas.data[0])).not.toContain('cierre');

    const cerradas = (await svc.listFondos({
      limit: 50,
      offset: 0,
      activo: false,
    })) as unknown as { data: Row[]; cerradas?: number };
    expect(Object.keys(cerradas)).not.toContain('cerradas');
    const porId = new Map(cerradas.data.map((f) => [f.id, f]));
    expect(porId.get(SAAB)!.cierre).toEqual({
      fecha: hoyCancun(),
      por_nombre: 'Marie Altamirano',
      notas: null,
    });
    expect(porId.get(SAAB)!.saldo).toBe(0);
    expect(porId.get(VIEJA)!.cierre).toBeNull();
  });

  it('la app del piloto NO recibe el renglón del cambio, pero sí su efecto', async () => {
    const { svc } = servicio(mundo());
    await svc.cambiarMontoFondo(
      GREG,
      { monto_fondo: 7000, entregado: true },
      MARIE,
    );
    const r = (await svc.getMyHistorial('u-greg', {
      desde: '2026-01-01',
    } as never)) as unknown as {
      fondo: Row;
      movimientos: Array<Row & { origen: string; concepto: string }>;
    };
    expect(r.movimientos.map((m) => m.origen)).toEqual([
      'caja',
      'gasto',
      'caja',
    ]);
    expect(r.movimientos[0].concepto).toBe('Entrega del aumento de fondo');
    expect(r.movimientos[0].por_reponer_despues).toBe(1200);
    expect(r.fondo.monto_fondo).toBe(7000);
    expect(r.fondo.por_reponer).toBe(1200);
  });
});
