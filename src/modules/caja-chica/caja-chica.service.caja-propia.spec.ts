import { CajaChicaService } from './caja-chica.service';
import type { SupabaseService } from '../supabase/supabase.service';
import { Rol } from '../../common/types/auth.types';
import {
  CODIGO_CAJA_AJENA_SOLO_CONSULTA,
  CODIGO_CAJA_DESTINO_SOLO_CONSULTA,
  CODIGO_CAJA_FONDEADA_SOLO_CONSULTA,
  CODIGO_CAJA_PROPIA_SOLO_CONSULTA,
  CODIGO_CAJA_SOLO_DIRECCION,
  MENSAJE_CAJA_PROPIA_SOLO_CONSULTA,
  mensajeCajaAjenaSoloConsulta,
  mensajeCajaDestinoSoloConsulta,
  mensajeCajaFondeadaSoloConsulta,
} from '../../common/roles.util';
import { hoyCancun } from '../../common/fecha-cancun.util';

// Sin la migración del cierre de mes ni la de «por pagar»: aquí se prueba
// quién puede mover una caja, no esos candados.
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
 * CAJA PROPIA FONDEADA POR OTRA = SOLO CONSULTA (28-dic-2026, invariante
 * 157). Pedido de la caja madre: «que en su perfil de caja no puedan ellos
 * mover, solo que vean su fondo y sus totales, pero desde el mío mover nada
 * más». Quien abre SU caja, y esa caja la fondea otra, recibe 403
 * `CAJA_PROPIA_SOLO_CONSULTA` en toda escritura; la sigue leyendo.
 * Dirección no tiene la veda.
 *
 * SOLO QUIEN LA FONDEA Y DIRECCIÓN LA MUEVEN (30-dic-2026, invariante 158).
 * Decisión de Dirección: «restringe para que solo la caja madre y dirección
 * muevan». El resto de la oficina recibe 403 `CAJA_FONDEADA_SOLO_CONSULTA`
 * en toda escritura de una caja que fondea otra.
 *
 * LA CAJA QUE NADIE FONDEA LA MUEVEN SU DUEÑO Y DIRECCIÓN (30-dic-2026,
 * invariante 159). Decisión de Dirección: «sí, restringe también la caja
 * madre y las cajas sin madre». El resto de la oficina recibe 403
 * `CAJA_AJENA_SOLO_CONSULTA`. Única salida: quien mueve una caja puede
 * colgar de ESA caja una caja suelta (solo el vínculo, nada más en el mismo
 * guardado); desde ahí la mueve como quien la fondea.
 *
 * COLGAR UNA CAJA DE OTRA TAMBIÉN MUEVE LA CAJA DESTINO (API 0.0.167): un
 * vínculo nuevo solo lo pone quien mueve la caja destino, o Dirección (403
 * `CAJA_DESTINO_SOLO_CONSULTA`).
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
 * Supabase falso sobre tablas en memoria. Imita dos reglas de la base: una
 * persona tiene UNA sola caja (23505 al insertar otra) y el espejo se va con
 * su movimiento de origen.
 */
function fakeSupabase(db: Tablas) {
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
        const filas = (db[tabla] ??= []);
        if (op.op === 'insert') {
          const nueva = definidos(op.valores ?? {});
          if (
            tabla === 'caja_chica_fondo' &&
            filas.some((f) => f.usuario_id === nueva.usuario_id)
          ) {
            return {
              data: null,
              error: { message: 'duplicate key', code: '23505' },
            };
          }
          secuencia += 1;
          const fila: Row = {
            id: `${tabla}-${secuencia}`,
            created_at: `2026-12-28T15:00:${String(secuencia % 60).padStart(2, '0')}.${String(secuencia).padStart(3, '0')}+00:00`,
            ...(tabla === 'caja_chica_movimiento'
              ? { espejo_de_id: null, cambio_fondo_id: null }
              : {}),
            ...nueva,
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
          for (let i = filas.length - 1; i >= 0; i--) {
            if (ids.has(filas[i].id) || ids.has(filas[i].espejo_de_id)) {
              filas.splice(i, 1);
            }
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

// Cajas: la MADRE (sin caja que la fondee) y las que ella fondea.
const F_MADRE = 'f-madre';
const F_OFICINA = 'f-oficina';
const F_FACTURACION = 'f-facturacion';
const F_DIRECCION = 'f-direccion';
const F_CERRADA = 'f-cerrada';
// Personas.
const U_MADRE = 'u-madre';
const U_OFICINA = 'u-oficina';
const U_FACTURACION = 'u-facturacion';
const U_DIRECCION = 'u-direccion';
const U_CERRADA = 'u-cerrada';
// Alguien de oficina que no tiene caja.
const U_SIN_CAJA = 'u-sin-caja';

const usuario = (id: string, nombre: string): Row => ({
  id,
  nombre,
  estado: 'ACTIVO',
  tiene_fondo_caja: true,
});
const fondo = (
  id: string,
  u: Row,
  rol: string,
  monto: number,
  extra: Row = {},
): Row => ({
  id,
  usuario_id: u.id,
  moneda: 'MXN',
  activo: true,
  es_acumulada: false,
  monto_fondo: monto,
  fondo_origen_id: F_MADRE,
  notas: null,
  usuario: {
    nombre: u.nombre,
    email: `${String(u.id)}@x.mx`,
    rol,
    estado: 'ACTIVO',
  },
  ...extra,
});
const mov = (
  id: string,
  fondoId: string,
  tipo: string,
  monto: number,
  extra: Row = {},
): Row => ({
  id,
  fondo_id: fondoId,
  tipo,
  monto: monto.toFixed(2),
  moneda: 'MXN',
  fecha: '2026-12-02',
  autorizado_por: null,
  referencia: null,
  notas: null,
  registrado_por: U_MADRE,
  espejo_de_id: null,
  cambio_fondo_id: null,
  created_at: '2026-12-02T15:00:00+00:00',
  ...extra,
});

function mundo(): Tablas {
  const uMadre = usuario(U_MADRE, 'Encargada de caja');
  const uOficina = usuario(U_OFICINA, 'Persona de oficina');
  const uFacturacion = usuario(U_FACTURACION, 'Persona de facturación');
  const uDireccion = usuario(U_DIRECCION, 'Persona de dirección');
  const uCerrada = usuario(U_CERRADA, 'Otra persona de oficina');
  const uSinCaja = usuario(U_SIN_CAJA, 'Persona de oficina sin caja');
  return {
    usuario: [uMadre, uOficina, uFacturacion, uDireccion, uCerrada, uSinCaja],
    caja_chica_fondo: [
      fondo(F_MADRE, uMadre, 'ADMIN', 40000, { fondo_origen_id: null }),
      fondo(F_OFICINA, uOficina, 'ADMIN', 1000),
      fondo(F_FACTURACION, uFacturacion, 'FACTURACION', 1500),
      fondo(F_DIRECCION, uDireccion, 'DIRECCION', 5000),
      fondo(F_CERRADA, uCerrada, 'ADMIN', 1000, { activo: false }),
    ],
    caja_chica_movimiento: [
      mov('r-madre', F_MADRE, 'REPOSICION', 40000, { fecha: '2026-12-01' }),
      mov('r-oficina', F_OFICINA, 'REPOSICION', 1000),
      mov('e-oficina', F_MADRE, 'REINTEGRO', 1000, {
        espejo_de_id: 'r-oficina',
        referencia: 'Fondeo a Persona de oficina',
      }),
      mov('r-facturacion', F_FACTURACION, 'REPOSICION', 1500),
      mov('e-facturacion', F_MADRE, 'REINTEGRO', 1500, {
        espejo_de_id: 'r-facturacion',
        referencia: 'Fondeo a Persona de facturación',
      }),
    ],
    gasto: [],
    caja_chica_fondo_cambio: [],
  };
}

function servicio() {
  const db = mundo();
  const { supabase, ops } = fakeSupabase(db);
  return { svc: new CajaChicaService(supabase), ops, db };
}

const escrituras = (ops: Op[]) => ops.filter((o) => o.op !== 'select');
const movsDe = (db: Tablas, fondoId: string) =>
  db.caja_chica_movimiento.filter((m) => m.fondo_id === fondoId);
const resultado = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    const r = (e as { getResponse?: () => unknown }).getResponse?.();
    return {
      status: (e as { getStatus?: () => number }).getStatus?.() ?? 500,
      error: (r as { error?: unknown } | undefined)?.error ?? null,
      message: (r as { message?: unknown } | undefined)?.message ?? null,
    };
  }
  return { status: 200, error: null, message: null };
};
const reposicion = (monto: number) =>
  ({ tipo: 'REPOSICION', monto, fecha: hoyCancun() }) as never;

describe('CajaChicaService — la caja propia fondeada por otra es de solo consulta', () => {
  beforeEach(() => {
    secuencia = 0;
  });

  // Las diez escrituras que mueven una caja o sus movimientos.
  const intentos = (
    svc: CajaChicaService,
    fondoId: string,
    movId: string,
    actor: string,
    rol: Rol,
  ): Array<[string, Promise<unknown>]> => [
    ['notas', svc.updateFondo(fondoId, { notas: 'x' }, actor, rol)],
    [
      'quitar el vínculo',
      svc.updateFondo(fondoId, { fondo_origen_id: null }, actor, rol),
    ],
    [
      'cambiar el monto por el PATCH',
      svc.updateFondo(fondoId, { monto_fondo: 9000 }, actor, rol),
    ],
    [
      'cerrar por el PATCH',
      svc.updateFondo(fondoId, { activo: false }, actor, rol),
    ],
    [
      'cambiar el fondo',
      svc.cambiarMontoFondo(
        fondoId,
        { monto_fondo: 9000, entregado: true },
        actor,
        rol,
      ),
    ],
    ['cerrar la caja', svc.cerrarFondo(fondoId, {}, actor, rol)],
    [
      'registrar una reposición',
      svc.createMovimiento(fondoId, reposicion(500), actor, rol),
    ],
    [
      'registrar un ajuste',
      svc.createMovimiento(
        fondoId,
        { tipo: 'AJUSTE', monto: -200, fecha: hoyCancun() } as never,
        actor,
        rol,
      ),
    ],
    [
      'corregir un movimiento',
      svc.updateMovimiento(movId, { monto: 5 }, actor, rol),
    ],
    ['eliminar un movimiento', svc.removeMovimiento(movId, rol, actor)],
  ];

  describe('quien abre SU caja fondeada no la mueve (403 CAJA_PROPIA_SOLO_CONSULTA)', () => {
    it.each([
      ['Administración', F_OFICINA, 'r-oficina', U_OFICINA, Rol.ADMIN],
      [
        'Facturación',
        F_FACTURACION,
        'r-facturacion',
        U_FACTURACION,
        Rol.FACTURACION,
      ],
    ])(
      '%s: ninguna escritura pasa y no se escribe nada',
      async (_nombre, fondoId, movId, actor, rol) => {
        const { svc, ops, db } = servicio();
        const antes = JSON.stringify(db);
        for (const [que, intento] of intentos(
          svc,
          fondoId,
          movId,
          actor,
          rol,
        )) {
          const r = await resultado(intento);
          expect([que, r.status, r.error]).toEqual([
            que,
            403,
            CODIGO_CAJA_PROPIA_SOLO_CONSULTA,
          ]);
          expect(r.message).toBe(MENSAJE_CAJA_PROPIA_SOLO_CONSULTA);
        }
        expect(escrituras(ops)).toEqual([]);
        expect(JSON.stringify(db)).toBe(antes);
      },
    );

    it('tampoco reabre su caja cerrada: ni con «Reabrir» ni abriéndose un fondo nuevo', async () => {
      const { svc, ops, db } = servicio();
      const reabrir = await resultado(
        svc.reabrirFondo(F_CERRADA, {}, U_CERRADA, Rol.ADMIN),
      );
      expect([reabrir.status, reabrir.error]).toEqual([
        403,
        CODIGO_CAJA_PROPIA_SOLO_CONSULTA,
      ]);
      // «Abrir fondo» para quien ya tiene una caja cerrada la reabre: con su
      // propia caja fondeada pasa por la misma veda.
      const abrir = await resultado(
        svc.createFondo(
          { usuario_id: U_CERRADA, monto_fondo: 1000 },
          U_CERRADA,
          Rol.ADMIN,
        ),
      );
      expect([abrir.status, abrir.error]).toEqual([
        403,
        CODIGO_CAJA_PROPIA_SOLO_CONSULTA,
      ]);
      expect(db.caja_chica_fondo.find((f) => f.id === F_CERRADA)!.activo).toBe(
        false,
      );
      expect(escrituras(ops).filter((o) => o.op !== 'insert')).toEqual([]);
      expect(db.caja_chica_fondo).toHaveLength(5);
    });
  });

  describe('una caja que fondea otra solo la mueven quien la fondea y Dirección (403 CAJA_FONDEADA_SOLO_CONSULTA)', () => {
    const MENSAJE = mensajeCajaFondeadaSoloConsulta('Encargada de caja');

    it.each([
      [
        'Administración, con caja propia',
        F_FACTURACION,
        'r-facturacion',
        U_OFICINA,
        Rol.ADMIN,
      ],
      [
        'Facturación, con caja propia',
        F_OFICINA,
        'r-oficina',
        U_FACTURACION,
        Rol.FACTURACION,
      ],
      [
        'Administración, sin caja',
        F_OFICINA,
        'r-oficina',
        U_SIN_CAJA,
        Rol.ADMIN,
      ],
    ])(
      '%s: ninguna escritura pasa en la caja de otra persona y no se escribe nada',
      async (_nombre, fondoId, movId, actor, rol) => {
        const { svc, ops, db } = servicio();
        const antes = JSON.stringify(db);
        for (const [que, intento] of intentos(
          svc,
          fondoId,
          movId,
          actor,
          rol,
        )) {
          const r = await resultado(intento);
          expect([que, r.status, r.error]).toEqual([
            que,
            403,
            CODIGO_CAJA_FONDEADA_SOLO_CONSULTA,
          ]);
          // El mensaje dice quién sí la mueve.
          expect(r.message).toBe(MENSAJE);
        }
        expect(escrituras(ops)).toEqual([]);
        expect(JSON.stringify(db)).toBe(antes);
      },
    );

    it('tampoco reabre la caja cerrada de otra persona: ni con «Reabrir» ni abriéndole un fondo', async () => {
      const { svc, ops, db } = servicio();
      const reabrir = await resultado(
        svc.reabrirFondo(F_CERRADA, {}, U_OFICINA, Rol.ADMIN),
      );
      expect([reabrir.status, reabrir.error]).toEqual([
        403,
        CODIGO_CAJA_FONDEADA_SOLO_CONSULTA,
      ]);
      const abrir = await resultado(
        svc.createFondo(
          { usuario_id: U_CERRADA, monto_fondo: 1000 },
          U_FACTURACION,
          Rol.FACTURACION,
        ),
      );
      expect([abrir.status, abrir.error, abrir.message]).toEqual([
        403,
        CODIGO_CAJA_FONDEADA_SOLO_CONSULTA,
        MENSAJE,
      ]);
      expect(db.caja_chica_fondo.find((f) => f.id === F_CERRADA)!.activo).toBe(
        false,
      );
      expect(escrituras(ops).filter((o) => o.op !== 'insert')).toEqual([]);
      expect(db.caja_chica_fondo).toHaveLength(5);
    });

    it('sin la caja que la fondea a la vista, solo Dirección la mueve', async () => {
      const { svc, db } = servicio();
      const fila = db.caja_chica_fondo.find((f) => f.id === F_OFICINA)!;
      fila.fondo_origen_id = 'f-que-ya-no-existe';
      for (const [actor, rol] of [
        [U_MADRE, Rol.ADMIN],
        [U_FACTURACION, Rol.FACTURACION],
      ] as const) {
        const r = await resultado(
          svc.updateFondo(F_OFICINA, { notas: 'x' }, actor, rol),
        );
        expect([r.status, r.error, r.message]).toEqual([
          403,
          CODIGO_CAJA_FONDEADA_SOLO_CONSULTA,
          mensajeCajaFondeadaSoloConsulta(),
        ]);
      }
      expect(fila.notas).toBeNull();
      await svc.updateFondo(
        F_OFICINA,
        { notas: 'de dirección' },
        U_DIRECCION,
        Rol.DIRECCION,
      );
      expect(fila.notas).toBe('de dirección');
    });

    it('Dirección mueve la caja que fondea otra persona', async () => {
      const { svc, db } = servicio();
      await svc.createMovimiento(
        F_OFICINA,
        reposicion(400),
        U_DIRECCION,
        Rol.DIRECCION,
      );
      await svc.cambiarMontoFondo(
        F_FACTURACION,
        { monto_fondo: 3000 },
        U_DIRECCION,
        Rol.DIRECCION,
      );
      expect(
        movsDe(db, F_OFICINA).some(
          (m) => m.tipo === 'REPOSICION' && Number(m.monto) === 400,
        ),
      ).toBe(true);
      expect(
        Number(
          db.caja_chica_fondo.find((f) => f.id === F_FACTURACION)!.monto_fondo,
        ),
      ).toBe(3000);
    });

    it('cambiar de quién depende y el monto en UN guardado: quién mueve se decide una vez, con la caja como estaba', async () => {
      const { svc, db } = servicio();
      const fila = db.caja_chica_fondo.find((f) => f.id === F_OFICINA)!;
      // Quien la fondea la pasa a otra caja y le sube el fondo en el mismo
      // guardado: los dos cambios entran, no se queda a medias.
      await svc.updateFondo(
        F_OFICINA,
        { fondo_origen_id: F_FACTURACION, monto_fondo: 2000 },
        U_MADRE,
        Rol.ADMIN,
      );
      expect([fila.fondo_origen_id, Number(fila.monto_fondo)]).toEqual([
        F_FACTURACION,
        2000,
      ]);
      // Desde ahí ya la fondea otra persona: es ella quien la mueve.
      const antes = await resultado(
        svc.updateFondo(F_OFICINA, { notas: 'x' }, U_MADRE, Rol.ADMIN),
      );
      expect([antes.status, antes.error, antes.message]).toEqual([
        403,
        CODIGO_CAJA_FONDEADA_SOLO_CONSULTA,
        mensajeCajaFondeadaSoloConsulta('Persona de facturación'),
      ]);
      await svc.updateFondo(
        F_OFICINA,
        { notas: 'de quien la fondea' },
        U_FACTURACION,
        Rol.FACTURACION,
      );
      expect(fila.notas).toBe('de quien la fondea');
    });

    it('quien no la fondea tampoco le quita el vínculo para después moverla', async () => {
      const { svc, db } = servicio();
      const r = await resultado(
        svc.updateFondo(
          F_FACTURACION,
          { fondo_origen_id: null, monto_fondo: 9000 },
          U_OFICINA,
          Rol.ADMIN,
        ),
      );
      expect([r.status, r.error]).toEqual([
        403,
        CODIGO_CAJA_FONDEADA_SOLO_CONSULTA,
      ]);
      const fila = db.caja_chica_fondo.find((f) => f.id === F_FACTURACION)!;
      expect([fila.fondo_origen_id, Number(fila.monto_fondo)]).toEqual([
        F_MADRE,
        1500,
      ]);
    });

    it('una llamada interna (sin rol) no pasa por la regla nueva; la caja propia sigue vedada', async () => {
      const { svc, db } = servicio();
      await svc.updateFondo(F_FACTURACION, { notas: 'interna' }, U_OFICINA);
      expect(
        db.caja_chica_fondo.find((f) => f.id === F_FACTURACION)!.notas,
      ).toBe('interna');
      const propia = await resultado(
        svc.updateFondo(F_OFICINA, { notas: 'x' }, U_OFICINA),
      );
      expect([propia.status, propia.error]).toEqual([
        403,
        CODIGO_CAJA_PROPIA_SOLO_CONSULTA,
      ]);
    });
  });

  describe('una caja que nadie fondea solo la mueven su dueño y Dirección (403 CAJA_AJENA_SOLO_CONSULTA)', () => {
    const F_SUELTA = 'f-suelta';
    const U_PILOTO = 'u-piloto';
    const DE_LA_MADRE = mensajeCajaAjenaSoloConsulta('Encargada de caja', true);
    const DEL_PILOTO = mensajeCajaAjenaSoloConsulta('Piloto Ejemplo', false);

    // La caja suelta de un piloto: nadie la fondea y su dueño no mueve cajas.
    const conCajaSuelta = (extra: Row = {}) => {
      const s = servicio();
      const uPiloto = usuario(U_PILOTO, 'Piloto Ejemplo');
      s.db.usuario.push(uPiloto);
      s.db.caja_chica_fondo.push(
        fondo(F_SUELTA, uPiloto, 'PILOTO', 2000, {
          fondo_origen_id: null,
          ...extra,
        }),
      );
      s.db.caja_chica_movimiento.push(
        mov('r-suelta', F_SUELTA, 'REPOSICION', 2000),
      );
      const suelta = () =>
        s.db.caja_chica_fondo.find((f) => f.id === F_SUELTA)!;
      return { ...s, suelta };
    };

    it.each([
      ['Administración, con caja propia', U_OFICINA, Rol.ADMIN],
      ['Facturación, con caja propia', U_FACTURACION, Rol.FACTURACION],
      ['Administración, sin caja', U_SIN_CAJA, Rol.ADMIN],
    ])(
      '%s: ninguna escritura pasa en la caja madre y no se escribe nada',
      async (_nombre, actor, rol) => {
        const { svc, ops, db } = servicio();
        const antes = JSON.stringify(db);
        for (const [que, intento] of intentos(
          svc,
          F_MADRE,
          'r-madre',
          actor,
          rol,
        )) {
          const r = await resultado(intento);
          expect([que, r.status, r.error]).toEqual([
            que,
            403,
            CODIGO_CAJA_AJENA_SOLO_CONSULTA,
          ]);
          // El mensaje dice de quién es y quién sí la mueve.
          expect(r.message).toBe(DE_LA_MADRE);
        }
        expect(escrituras(ops)).toEqual([]);
        expect(JSON.stringify(db)).toBe(antes);
      },
    );

    it('la caja suelta de un piloto: ni quien tiene la caja madre la mueve, y el texto no promete que el piloto pueda', async () => {
      const { svc, ops, db } = conCajaSuelta();
      const antes = JSON.stringify(db);
      for (const [que, intento] of intentos(
        svc,
        F_SUELTA,
        'r-suelta',
        U_MADRE,
        Rol.ADMIN,
      )) {
        const r = await resultado(intento);
        expect([que, r.status, r.error, r.message]).toEqual([
          que,
          403,
          CODIGO_CAJA_AJENA_SOLO_CONSULTA,
          DEL_PILOTO,
        ]);
      }
      expect(escrituras(ops)).toEqual([]);
      expect(JSON.stringify(db)).toBe(antes);
    });

    it('tampoco reabre la caja suelta cerrada de otra persona: ni con «Reabrir» ni abriéndole un fondo', async () => {
      const { svc, suelta } = conCajaSuelta({ activo: false });
      const reabrir = await resultado(
        svc.reabrirFondo(F_SUELTA, {}, U_MADRE, Rol.ADMIN),
      );
      expect([reabrir.status, reabrir.error]).toEqual([
        403,
        CODIGO_CAJA_AJENA_SOLO_CONSULTA,
      ]);
      const abrir = await resultado(
        svc.createFondo(
          { usuario_id: U_PILOTO, monto_fondo: 2000 },
          U_OFICINA,
          Rol.ADMIN,
        ),
      );
      expect([abrir.status, abrir.error]).toEqual([
        403,
        CODIGO_CAJA_AJENA_SOLO_CONSULTA,
      ]);
      expect(suelta().activo).toBe(false);
    });

    it('Dirección mueve la caja madre y la caja suelta', async () => {
      const { svc, db, suelta } = conCajaSuelta();
      await svc.updateFondo(
        F_MADRE,
        { notas: 'de dirección' },
        U_DIRECCION,
        Rol.DIRECCION,
      );
      await svc.createMovimiento(
        F_SUELTA,
        reposicion(250),
        U_DIRECCION,
        Rol.DIRECCION,
      );
      await svc.cambiarMontoFondo(
        F_SUELTA,
        { monto_fondo: 3000 },
        U_DIRECCION,
        Rol.DIRECCION,
      );
      expect(db.caja_chica_fondo.find((f) => f.id === F_MADRE)!.notas).toBe(
        'de dirección',
      );
      expect(Number(suelta().monto_fondo)).toBe(3000);
      expect(
        movsDe(db, F_SUELTA).some(
          (m) => m.tipo === 'REPOSICION' && Number(m.monto) === 250,
        ),
      ).toBe(true);
    });

    it('una llamada interna (sin rol) no lleva la veda', async () => {
      const { svc, db } = servicio();
      await svc.updateFondo(F_MADRE, { notas: 'interna' }, U_OFICINA);
      expect(db.caja_chica_fondo.find((f) => f.id === F_MADRE)!.notas).toBe(
        'interna',
      );
    });

    describe('«colgarla de tu caja»: la única salida', () => {
      it('quien tiene la caja madre cuelga de la suya una caja suelta, y desde ahí la mueve como quien la fondea', async () => {
        const { svc, db, suelta } = conCajaSuelta();
        await svc.updateFondo(
          F_SUELTA,
          { fondo_origen_id: F_MADRE },
          U_MADRE,
          Rol.ADMIN,
        );
        expect(suelta().fondo_origen_id).toBe(F_MADRE);
        // Solo el vínculo: el fondeo de antes no se toca sin pedirlo.
        expect(
          movsDe(db, F_MADRE).some((m) => m.espejo_de_id === 'r-suelta'),
        ).toBe(false);
        const creado = (await svc.createMovimiento(
          F_SUELTA,
          reposicion(300),
          U_MADRE,
          Rol.ADMIN,
        )) as { id: string };
        const espejo = movsDe(db, F_MADRE).find(
          (m) => m.espejo_de_id === creado.id,
        )!;
        expect([espejo.tipo, Number(espejo.monto)]).toEqual(['REINTEGRO', 300]);
        await svc.cambiarMontoFondo(
          F_SUELTA,
          { monto_fondo: 2500 },
          U_MADRE,
          Rol.ADMIN,
        );
        expect(Number(suelta().monto_fondo)).toBe(2500);
        // El resto de la oficina sigue sin moverla: ahora por quien la fondea.
        const otra = await resultado(
          svc.updateFondo(F_SUELTA, { notas: 'x' }, U_OFICINA, Rol.ADMIN),
        );
        expect([otra.status, otra.error]).toEqual([
          403,
          CODIGO_CAJA_FONDEADA_SOLO_CONSULTA,
        ]);
      });

      it('con «descontar también lo ya registrado» el fondeo de antes cae en la caja madre', async () => {
        const { svc, db, suelta } = conCajaSuelta();
        await svc.updateFondo(
          F_SUELTA,
          { fondo_origen_id: F_MADRE, retroactivo: true },
          U_MADRE,
          Rol.ADMIN,
        );
        expect(suelta().fondo_origen_id).toBe(F_MADRE);
        const espejo = movsDe(db, F_MADRE).find(
          (m) => m.espejo_de_id === 'r-suelta',
        )!;
        expect([espejo.tipo, Number(espejo.monto)]).toEqual([
          'REINTEGRO',
          2000,
        ]);
      });

      it('es SOLO el vínculo: con monto, notas o cierre en el mismo guardado no pasa nada', async () => {
        const { svc, ops, db } = conCajaSuelta();
        const antes = JSON.stringify(db);
        for (const dto of [
          { fondo_origen_id: F_MADRE, monto_fondo: 9000 },
          { fondo_origen_id: F_MADRE, notas: 'x' },
          { fondo_origen_id: F_MADRE, activo: false },
          { fondo_origen_id: F_MADRE, es_acumulada: true },
        ]) {
          const r = await resultado(
            svc.updateFondo(F_SUELTA, dto, U_MADRE, Rol.ADMIN),
          );
          expect([Object.keys(dto)[1], r.status, r.error]).toEqual([
            Object.keys(dto)[1],
            403,
            CODIGO_CAJA_AJENA_SOLO_CONSULTA,
          ]);
        }
        expect(escrituras(ops)).toEqual([]);
        expect(JSON.stringify(db)).toBe(antes);
      });

      it('no la cuelga quien no mueve la caja destino, ni de la caja de Dirección', async () => {
        const { svc, ops, db } = conCajaSuelta();
        const antes = JSON.stringify(db);
        for (const [caso, destino, actor, rol] of [
          // De su propia caja, que fondea otra: no la mueve.
          ['de su caja fondeada', F_OFICINA, U_OFICINA, Rol.ADMIN],
          // De la caja madre sin ser su dueña.
          ['de la caja madre ajena', F_MADRE, U_OFICINA, Rol.ADMIN],
          ['sin caja', F_MADRE, U_SIN_CAJA, Rol.ADMIN],
          ['Facturación', F_MADRE, U_FACTURACION, Rol.FACTURACION],
          // La caja de Dirección no la toca Administración (invariante 122).
          ['de la caja de Dirección', F_DIRECCION, U_MADRE, Rol.ADMIN],
          // De sí misma.
          ['de sí misma', F_SUELTA, U_MADRE, Rol.ADMIN],
        ] as const) {
          const r = await resultado(
            svc.updateFondo(F_SUELTA, { fondo_origen_id: destino }, actor, rol),
          );
          expect([caso, r.status, r.error]).toEqual([
            caso,
            403,
            CODIGO_CAJA_AJENA_SOLO_CONSULTA,
          ]);
        }
        expect(escrituras(ops)).toEqual([]);
        expect(JSON.stringify(db)).toBe(antes);
      });

      it('la salida es para la caja SUELTA: una que ya fondea otra sigue siendo de quien la fondea', async () => {
        const { svc, db } = servicio();
        // Alguien de oficina sin caja no se lleva la caja de un compañero a
        // la caja madre de otra persona ni a ninguna otra.
        const r = await resultado(
          svc.updateFondo(
            F_FACTURACION,
            { fondo_origen_id: F_OFICINA },
            U_OFICINA,
            Rol.ADMIN,
          ),
        );
        expect([r.status, r.error]).toEqual([
          403,
          CODIGO_CAJA_FONDEADA_SOLO_CONSULTA,
        ]);
        expect(
          db.caja_chica_fondo.find((f) => f.id === F_FACTURACION)!
            .fondo_origen_id,
        ).toBe(F_MADRE);
      });
    });

    describe('colgar una caja de otra también mueve la caja destino (403 CAJA_DESTINO_SOLO_CONSULTA)', () => {
      const origenDe = (db: Tablas, id: string) =>
        db.caja_chica_fondo.find((f) => f.id === id)!.fondo_origen_id;

      it('quien tiene una caja suelta no la cuelga por su cuenta de la caja madre de otra persona', async () => {
        const { svc, ops, db } = servicio();
        // La caja de alguien de oficina, todavía sin madre: es suya y la mueve.
        db.caja_chica_fondo.find((f) => f.id === F_OFICINA)!.fondo_origen_id =
          null;
        const antes = JSON.stringify(db);
        for (const dto of [
          { fondo_origen_id: F_MADRE },
          { fondo_origen_id: F_MADRE, retroactivo: true },
        ]) {
          const r = await resultado(
            svc.updateFondo(F_OFICINA, dto, U_OFICINA, Rol.ADMIN),
          );
          expect([r.status, r.error, r.message]).toEqual([
            403,
            CODIGO_CAJA_DESTINO_SOLO_CONSULTA,
            mensajeCajaDestinoSoloConsulta('Encargada de caja'),
          ]);
        }
        expect(escrituras(ops)).toEqual([]);
        expect(JSON.stringify(db)).toBe(antes);
        // La cuelga quien mueve la caja madre («colgarla de tu caja»).
        await svc.updateFondo(
          F_OFICINA,
          { fondo_origen_id: F_MADRE },
          U_MADRE,
          Rol.ADMIN,
        );
        expect(origenDe(db, F_OFICINA)).toBe(F_MADRE);
      });

      it('quien fondea una caja no la pasa a una caja que no mueve', async () => {
        const { svc, ops, db } = conCajaSuelta();
        const antes = JSON.stringify(db);
        const r = await resultado(
          svc.updateFondo(
            F_OFICINA,
            { fondo_origen_id: F_SUELTA, retroactivo: true },
            U_MADRE,
            Rol.ADMIN,
          ),
        );
        expect([r.status, r.error, r.message]).toEqual([
          403,
          CODIGO_CAJA_DESTINO_SOLO_CONSULTA,
          mensajeCajaDestinoSoloConsulta('Piloto Ejemplo'),
        ]);
        expect(escrituras(ops)).toEqual([]);
        expect(JSON.stringify(db)).toBe(antes);
      });

      it('la caja de Dirección como destino responde lo mismo que al leerla (invariante 122)', async () => {
        const { svc, ops } = servicio();
        const r = await resultado(
          svc.updateFondo(
            F_OFICINA,
            { fondo_origen_id: F_DIRECCION },
            U_MADRE,
            Rol.ADMIN,
          ),
        );
        expect([r.status, r.error]).toEqual([403, CODIGO_CAJA_SOLO_DIRECCION]);
        expect(escrituras(ops)).toEqual([]);
      });

      it('quien fondea una caja la pasa a otra caja que también mueve, y le quita el vínculo', async () => {
        const { svc, db } = servicio();
        // Las dos las fondea su caja: mueve la que cuelga y la caja destino.
        await svc.updateFondo(
          F_OFICINA,
          { fondo_origen_id: F_FACTURACION },
          U_MADRE,
          Rol.ADMIN,
        );
        expect(origenDe(db, F_OFICINA)).toBe(F_FACTURACION);
        // Quitar el vínculo no tiene caja destino.
        await svc.updateFondo(
          F_FACTURACION,
          { fondo_origen_id: null },
          U_MADRE,
          Rol.ADMIN,
        );
        expect(origenDe(db, F_FACTURACION)).toBeNull();
      });

      it('repetir el vínculo que ya tiene no pregunta por el destino: lo decide quien ya mueve la caja', async () => {
        // Cadena: la caja de oficina (que fondea la caja madre) fondea a su
        // vez la caja del piloto. Su dueña la mueve (158) aunque su propia
        // caja sea de solo consulta para ella (157).
        const { svc, db } = conCajaSuelta({ fondo_origen_id: F_OFICINA });
        await svc.updateFondo(
          F_SUELTA,
          { fondo_origen_id: F_OFICINA, retroactivo: true },
          U_OFICINA,
          Rol.ADMIN,
        );
        const espejo = movsDe(db, F_OFICINA).find(
          (m) => m.espejo_de_id === 'r-suelta',
        )!;
        expect([espejo.tipo, Number(espejo.monto)]).toEqual([
          'REINTEGRO',
          2000,
        ]);
        // Pero no la pasa a la caja madre, que no mueve.
        const r = await resultado(
          svc.updateFondo(
            F_SUELTA,
            { fondo_origen_id: F_MADRE },
            U_OFICINA,
            Rol.ADMIN,
          ),
        );
        expect([r.status, r.error]).toEqual([
          403,
          CODIGO_CAJA_DESTINO_SOLO_CONSULTA,
        ]);
        expect(origenDe(db, F_SUELTA)).toBe(F_OFICINA);
      });

      it('Dirección y una llamada interna (sin rol) cuelgan cualquier caja de cualquier otra', async () => {
        const { svc, db } = conCajaSuelta();
        await svc.updateFondo(
          F_OFICINA,
          { fondo_origen_id: F_SUELTA },
          U_DIRECCION,
          Rol.DIRECCION,
        );
        expect(origenDe(db, F_OFICINA)).toBe(F_SUELTA);
        await svc.updateFondo(
          F_FACTURACION,
          { fondo_origen_id: F_SUELTA },
          U_SIN_CAJA,
        );
        expect(origenDe(db, F_FACTURACION)).toBe(F_SUELTA);
      });
    });
  });

  describe('quién SÍ la mueve', () => {
    it('quien se la fondea registra la reposición y su espejo cae en la caja madre', async () => {
      const { svc, db } = servicio();
      const creado = (await svc.createMovimiento(
        F_OFICINA,
        reposicion(500),
        U_MADRE,
        Rol.ADMIN,
      )) as { id: string };
      expect(
        movsDe(db, F_OFICINA).map((m) => [m.tipo, Number(m.monto)]),
      ).toEqual([
        ['REPOSICION', 1000],
        ['REPOSICION', 500],
      ]);
      const espejo = movsDe(db, F_MADRE).find(
        (m) => m.espejo_de_id === creado.id,
      )!;
      expect([espejo.tipo, Number(espejo.monto)]).toEqual(['REINTEGRO', 500]);
    });

    it('quien se la fondea cambia el fondo, corrige y elimina movimientos de esa caja', async () => {
      const { svc, db } = servicio();
      await svc.cambiarMontoFondo(
        F_OFICINA,
        { monto_fondo: 2000 },
        U_MADRE,
        Rol.ADMIN,
      );
      expect(
        Number(
          db.caja_chica_fondo.find((f) => f.id === F_OFICINA)!.monto_fondo,
        ),
      ).toBe(2000);
      await svc.updateMovimiento(
        'r-oficina',
        { notas: 'corregido' },
        U_MADRE,
        Rol.ADMIN,
      );
      expect(
        db.caja_chica_movimiento.find((m) => m.id === 'r-oficina')!.notas,
      ).toBe('corregido');
      await svc.removeMovimiento('r-oficina', Rol.ADMIN, U_MADRE);
      expect(movsDe(db, F_OFICINA)).toEqual([]);
    });

    it('la caja madre (nadie la fondea) la mueve su dueña como siempre', async () => {
      const { svc, db } = servicio();
      await svc.createMovimiento(F_MADRE, reposicion(700), U_MADRE, Rol.ADMIN);
      await svc.updateFondo(F_MADRE, { notas: 'nota' }, U_MADRE, Rol.ADMIN);
      expect(
        movsDe(db, F_MADRE).some(
          (m) => m.tipo === 'REPOSICION' && Number(m.monto) === 700,
        ),
      ).toBe(true);
      expect(db.caja_chica_fondo.find((f) => f.id === F_MADRE)!.notas).toBe(
        'nota',
      );
    });

    it('la caja madre ya NO la mueve otra persona de gestión (invariante 159): solo su dueña y Dirección', async () => {
      const { svc, db } = servicio();
      const r = await resultado(
        svc.createMovimiento(F_MADRE, reposicion(300), U_OFICINA, Rol.ADMIN),
      );
      expect([r.status, r.error]).toEqual([
        403,
        CODIGO_CAJA_AJENA_SOLO_CONSULTA,
      ]);
      expect(
        movsDe(db, F_MADRE).some(
          (m) => m.tipo === 'REPOSICION' && Number(m.monto) === 300,
        ),
      ).toBe(false);
      await svc.createMovimiento(
        F_MADRE,
        reposicion(300),
        U_DIRECCION,
        Rol.DIRECCION,
      );
      expect(
        movsDe(db, F_MADRE).some(
          (m) => m.tipo === 'REPOSICION' && Number(m.monto) === 300,
        ),
      ).toBe(true);
    });

    it('Dirección no tiene la veda ni en su propia caja fondeada', async () => {
      const { svc, db } = servicio();
      await svc.createMovimiento(
        F_DIRECCION,
        reposicion(900),
        U_DIRECCION,
        Rol.DIRECCION,
      );
      await svc.updateFondo(
        F_DIRECCION,
        { notas: 'de dirección' },
        U_DIRECCION,
        Rol.DIRECCION,
      );
      await svc.cambiarMontoFondo(
        F_DIRECCION,
        { monto_fondo: 6000 },
        U_DIRECCION,
        Rol.DIRECCION,
      );
      const f = db.caja_chica_fondo.find((x) => x.id === F_DIRECCION)!;
      expect([f.notas, Number(f.monto_fondo)]).toEqual(['de dirección', 6000]);
      expect(
        movsDe(db, F_DIRECCION).some(
          (m) => m.tipo === 'REPOSICION' && Number(m.monto) === 900,
        ),
      ).toBe(true);
    });

    it('Dirección reabre su caja al abrirse un fondo; quien la fondea reabre la de otra persona', async () => {
      const { svc, db } = servicio();
      const fila = () => db.caja_chica_fondo.find((f) => f.id === F_CERRADA)!;
      await svc.createFondo(
        { usuario_id: U_CERRADA, monto_fondo: 1000 },
        U_CERRADA,
        Rol.DIRECCION,
      );
      expect(fila().activo).toBe(true);
      fila().activo = false;
      await svc.createFondo(
        { usuario_id: U_CERRADA, monto_fondo: 1000 },
        U_MADRE,
        Rol.ADMIN,
      );
      expect(fila().activo).toBe(true);
    });

    it('«Abrir fondo» ya lleva el rol: Administración tampoco reabre así la caja cerrada de Dirección (invariante 122)', async () => {
      const { svc, db } = servicio();
      const fila = () => db.caja_chica_fondo.find((f) => f.id === F_DIRECCION)!;
      fila().activo = false;
      const r = await resultado(
        svc.createFondo(
          { usuario_id: U_DIRECCION, monto_fondo: 5000 },
          U_MADRE,
          Rol.ADMIN,
        ),
      );
      expect([r.status, r.error]).toEqual([403, CODIGO_CAJA_SOLO_DIRECCION]);
      expect(fila().activo).toBe(false);
    });
  });

  describe('la consulta no cambia y dice si es de solo consulta', () => {
    type Detalle = {
      id: string;
      saldo: number;
      historial: unknown[];
      caja_propia_solo_consulta?: boolean;
    };

    it('la dueña sigue viendo su caja: el detalle y la vista previa del cierre no llevan la veda', async () => {
      const { svc } = servicio();
      const d = (await svc.getFondoDetail(
        F_OFICINA,
        Rol.ADMIN,
        U_OFICINA,
      )) as unknown as Detalle;
      expect([d.id, d.saldo, d.historial.length]).toEqual([F_OFICINA, 1000, 1]);
      expect(d.caja_propia_solo_consulta).toBe(true);
      const cierre = await resultado(svc.previewCierre(F_OFICINA, Rol.ADMIN));
      expect(cierre.status).toBe(200);
    });

    it('el detalle dice `caja_propia_solo_consulta` según QUIÉN pregunta', async () => {
      const { svc } = servicio();
      const flag = async (fondoId: string, rol: Rol, actor?: string) =>
        ((await svc.getFondoDetail(fondoId, rol, actor)) as unknown as Detalle)
          .caja_propia_solo_consulta;
      // Solo dice si la caja es de quien pregunta: la de otra persona, no
      // (para eso está `caja_solo_consulta`, abajo).
      expect(await flag(F_OFICINA, Rol.ADMIN, U_MADRE)).toBe(false);
      expect(await flag(F_OFICINA, Rol.FACTURACION, U_FACTURACION)).toBe(false);
      // La caja madre no la fondea nadie.
      expect(await flag(F_MADRE, Rol.ADMIN, U_MADRE)).toBe(false);
      // Dirección, aun en su propia caja fondeada.
      expect(await flag(F_DIRECCION, Rol.DIRECCION, U_DIRECCION)).toBe(false);
      expect(await flag(F_FACTURACION, Rol.FACTURACION, U_FACTURACION)).toBe(
        true,
      );
      // Sin saber quién pregunta, la llave no viaja.
      const sinActor = (await svc.getFondoDetail(
        F_OFICINA,
        Rol.ADMIN,
      )) as unknown as Detalle;
      expect('caja_propia_solo_consulta' in sinActor).toBe(false);
    });

    it('la lista marca solo la fila propia de quien pregunta', async () => {
      const { svc } = servicio();
      const lista = async (rol: Rol, actor?: string) =>
        (
          (await svc.listFondos({ limit: 50, offset: 0 }, rol, actor)) as {
            data: Array<{ id: string; caja_propia_solo_consulta?: boolean }>;
          }
        ).data;
      expect(
        (await lista(Rol.ADMIN, U_OFICINA)).map((f) => [
          f.id,
          f.caja_propia_solo_consulta,
        ]),
      ).toEqual([
        // La de Dirección no la ve Administración (invariante 122).
        [F_MADRE, false],
        [F_OFICINA, true],
        [F_FACTURACION, false],
      ]);
      expect(
        (await lista(Rol.FACTURACION, U_FACTURACION)).map((f) => [
          f.id,
          f.caja_propia_solo_consulta,
        ]),
      ).toEqual([
        [F_MADRE, false],
        [F_OFICINA, false],
        [F_FACTURACION, true],
        [F_DIRECCION, false],
      ]);
      expect(
        (await lista(Rol.DIRECCION, U_DIRECCION)).every(
          (f) => f.caja_propia_solo_consulta === false,
        ),
      ).toBe(true);
      expect(
        (await lista(Rol.ADMIN, U_MADRE)).every(
          (f) => f.caja_propia_solo_consulta === false,
        ),
      ).toBe(true);
      expect(
        (await lista(Rol.ADMIN)).some((f) => 'caja_propia_solo_consulta' in f),
      ).toBe(false);
    });

    it('el detalle dice `caja_solo_consulta`: quien pregunta NO mueve esa caja, sea suya o de otra persona', async () => {
      const { svc } = servicio();
      const flag = async (fondoId: string, rol: Rol, actor?: string) =>
        (
          (await svc.getFondoDetail(fondoId, rol, actor)) as unknown as {
            caja_solo_consulta?: boolean;
          }
        ).caja_solo_consulta;
      // Quien la fondea y Dirección: la mueven.
      expect(await flag(F_OFICINA, Rol.ADMIN, U_MADRE)).toBe(false);
      expect(await flag(F_OFICINA, Rol.DIRECCION, U_DIRECCION)).toBe(false);
      expect(await flag(F_DIRECCION, Rol.DIRECCION, U_DIRECCION)).toBe(false);
      // Su dueña y el resto de la oficina: solo la consultan.
      expect(await flag(F_OFICINA, Rol.ADMIN, U_OFICINA)).toBe(true);
      expect(await flag(F_OFICINA, Rol.FACTURACION, U_FACTURACION)).toBe(true);
      expect(await flag(F_OFICINA, Rol.ADMIN, U_SIN_CAJA)).toBe(true);
      // La caja madre no la fondea nadie: la mueven su dueña y Dirección; el
      // resto de la oficina solo la consulta (invariante 159).
      expect(await flag(F_MADRE, Rol.ADMIN, U_MADRE)).toBe(false);
      expect(await flag(F_MADRE, Rol.DIRECCION, U_DIRECCION)).toBe(false);
      expect(await flag(F_MADRE, Rol.ADMIN, U_OFICINA)).toBe(true);
      expect(await flag(F_MADRE, Rol.FACTURACION, U_FACTURACION)).toBe(true);
      expect(await flag(F_MADRE, Rol.ADMIN, U_SIN_CAJA)).toBe(true);
      // Sin saber quién pregunta, la llave no viaja.
      const sinActor = await svc.getFondoDetail(F_OFICINA, Rol.ADMIN);
      expect('caja_solo_consulta' in (sinActor as object)).toBe(false);
    });

    it('el detalle de la caja madre dice cuáles de las cajas que fondea mueve quien pregunta', async () => {
      const { svc } = servicio();
      const hijas = async (rol: Rol, actor?: string) =>
        (
          (await svc.getFondoDetail(F_MADRE, rol, actor)) as unknown as {
            cajas_fondeadas: Array<{
              id: string;
              caja_solo_consulta?: boolean;
            }> | null;
          }
        ).cajas_fondeadas ?? [];
      const deLaMadre = await hijas(Rol.ADMIN, U_MADRE);
      expect(deLaMadre.length).toBeGreaterThan(0);
      expect(deLaMadre.every((c) => c.caja_solo_consulta === false)).toBe(true);
      expect(
        (await hijas(Rol.DIRECCION, U_DIRECCION)).every(
          (c) => c.caja_solo_consulta === false,
        ),
      ).toBe(true);
      // Otra persona de la oficina ve el resumen, pero no las mueve.
      const deOtra = await hijas(Rol.ADMIN, U_OFICINA);
      expect(deOtra.length).toBeGreaterThan(0);
      expect(deOtra.every((c) => c.caja_solo_consulta === true)).toBe(true);
      expect(
        (await hijas(Rol.ADMIN)).some((c) => 'caja_solo_consulta' in c),
      ).toBe(false);
    });

    it('la lista dice `caja_solo_consulta` por fila, con una sola lectura de las cajas madre', async () => {
      const { svc, ops } = servicio();
      const lista = async (rol: Rol, actor?: string) =>
        (
          (await svc.listFondos({ limit: 50, offset: 0 }, rol, actor)) as {
            data: Array<{ id: string; caja_solo_consulta?: boolean }>;
          }
        ).data.map((f) => [f.id, f.caja_solo_consulta]);
      // La caja madre incluida: no es de quien pregunta (invariante 159).
      expect(await lista(Rol.ADMIN, U_OFICINA)).toEqual([
        [F_MADRE, true],
        [F_OFICINA, true],
        [F_FACTURACION, true],
      ]);
      expect(await lista(Rol.FACTURACION, U_FACTURACION)).toEqual([
        [F_MADRE, true],
        [F_OFICINA, true],
        [F_FACTURACION, true],
        [F_DIRECCION, true],
      ]);
      // Quien las fondea (su caja madre incluida) y Dirección mueven todas.
      for (const [rol, actor] of [
        [Rol.ADMIN, U_MADRE],
        [Rol.DIRECCION, U_DIRECCION],
      ] as const) {
        expect(
          (await lista(rol, actor)).every(([, solo]) => solo === false),
        ).toBe(true);
      }
      expect(
        (await lista(Rol.ADMIN)).every(([, solo]) => solo === undefined),
      ).toBe(true);
      // La caja madre viene en la misma página: no se lee de más.
      const antes = ops.length;
      await lista(Rol.ADMIN, U_OFICINA);
      const lecturasDeFondos = ops
        .slice(antes)
        .filter((o) => o.tabla === 'caja_chica_fondo').length;
      const sinPreguntar = ops.length;
      await lista(Rol.ADMIN);
      expect(
        ops.slice(sinPreguntar).filter((o) => o.tabla === 'caja_chica_fondo')
          .length,
      ).toBe(lecturasDeFondos);
    });
  });
});
