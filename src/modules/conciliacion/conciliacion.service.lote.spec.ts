import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  type Logger,
} from '@nestjs/common';
import {
  ConciliacionService,
  MENSAJE_RESUMEN_MUY_GRANDE,
} from './conciliacion.service';
import type { SupabaseService } from '../supabase/supabase.service';
import type { PyservicesService } from '../pyservices/pyservices.service';
import type { IaUsoService } from '../ia-uso/ia-uso.service';
import {
  errorBd,
  rpcPartes,
  sembrarPartes,
  TABLA_PARTES,
  VISTA_CONCILIACION,
  type OpcionesRpc,
  ErrorBd,
} from './conciliacion-partes.fixture-spec';
import {
  MENSAJE_CARGO_CAMBIO,
  mensajeErrorPartes,
  mensajeLoteInvalido,
  mensajeMovimientoConGastos,
} from './conciliacion-parcial.util';
import { MENSAJE_SIN_MONEDA_CUENTA } from './gastos-candidatos.util';
import { GASTO_EXCLUIDO_COLS } from './candidatos-excluidos.util';
import { fechaNota } from '../../common/vinculo-no-bancario.util';
import { hoyCancun } from '../../common/fecha-cancun.util';

// CIERRE DE MES (16-oct-2026, invariante 89): este spec congela la conducta
// SIN la migración 20261016000004 (0.0.87 byte a byte); la conducta con la
// migración vive en los specs `*.cierre-mes.spec.ts`.
jest.mock('../../common/cierre-mes-disponible.util', () => ({
  ...jest.requireActual<Record<string, unknown>>(
    '../../common/cierre-mes-disponible.util',
  ),
  cierreMesDisponible: jest.fn(() => Promise.resolve(false)),
}));

/**
 * 1 CARGO DEL BANCO ↔ N GASTOS («lote», 2-oct-2026, API 0.0.52, migración
 * 20261002000002). Caso REAL de prod: 29 «Pago VIP SAESA» capturados por
 * Jimmy Chi el 30-sep y los SPEI del 24-sep de GASTOS GNRAL — 8,404.20 =
 * 3 × 2,801.40 (#315, #319, #326), 4,462.75 = 2,231.37 + 2,231.38 (o 2 ×
 * 2,231.37 + 0.01: SAESA factura 2,231.375) y 2,236.25 = 2 × 1,118.12 +
 * 0.01. Se congela:
 * - la liga del lote por la RPC (puente, espejo `gasto_id` null,
 *   `gastos_n`, gastos cubiertos que escribe la BD) y la respuesta
 *   `gastos_estado`;
 * - los 409 con su texto y `details` (CARGO_NO_CUADRA, LOTE_MONEDA_DISTINTA,
 *   GASTO_YA_CUBIERTO con `gasto_id`, MOVIMIENTO_CON_LOTE) ANTES de escribir
 *   y la traducción del error de la BD (hint + detail JSON) y del 503;
 * - desligar el lote; el reemplazo [A] → [A, B]; la re-liga idéntica;
 * - lectores: lista (`gastos[]`, `gastos_suma`, `gastos_diferencia`),
 *   resumen (`diferencia_lotes`), Excel («Conciliado con» y «Matrícula»),
 *   gastos sin banco con la PARTE (no el |monto| del SPEI);
 * - `GET …/gastos-candidatos` (búsqueda, orden, truncado, 400/404/503);
 * - SIN la migración: 503 en lo nuevo y NINGUNA consulta nombra `gastos_n`,
 *   la puente ni la vista (salvo la sonda).
 */
type Row = Record<string, unknown>;
type Tablas = Record<string, Row[]>;

const CTA = 'cta-gastos';
const CTA_USD = 'cta-usd';
const USER = 'user-1';

const txt = (v: unknown): string =>
  typeof v === 'string'
    ? v
    : typeof v === 'number' || typeof v === 'boolean'
      ? String(v)
      : v == null
        ? ''
        : JSON.stringify(v);

const cmp = (a: unknown, b: unknown): number => {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof b === 'number') return Number(a) - b;
  const sa = txt(a);
  const sb = txt(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
};

/** Parte una lista PostgREST por comas de nivel 0. */
function partirNivel0(s: string): string[] {
  const out: string[] = [];
  let nivel = 0;
  let actual = '';
  for (const ch of s) {
    if (ch === '(') nivel += 1;
    if (ch === ')') nivel -= 1;
    if (ch === ',' && nivel === 0) {
      out.push(actual.trim());
      actual = '';
      continue;
    }
    actual += ch;
  }
  if (actual.trim()) out.push(actual.trim());
  return out;
}

/** Comodín `*x*` / `%x%` de ilike ⇒ «contiene» (sin distinguir mayúsculas). */
const contiene = (valor: unknown, patron: string) => {
  const p = patron.replace(/^[*%]|[*%]$/g, '').toLowerCase();
  return txt(valor).toLowerCase().includes(p);
};

interface OpcionesFake {
  /** Migración 20261002000002 SIN aplicar. */
  sinPartes?: boolean;
  rpc?: OpcionesRpc;
  /** Tablas cuya lectura falla (lectura best-effort de la lista). */
  fallaLectura?: string[];
  /** Tope de filas por respuesta, como `max-rows` de PostgREST (sin aviso). */
  maxFilas?: number;
  /** UPDATE que la BD rechaza (trigger / constraint diferido). */
  falloUpdate?: { tabla: string; error: Row | ErrorBd };
  /** Migración 20261005000002 SIN aplicar (`factura_recibida.serie`). */
  sinSerieFolio?: boolean;
  /**
   * Migración 20261012000001 SIN aplicar (`movimiento_bancario.orden_archivo`,
   * conciliación al revés 13-oct-2026): la sonda y cualquier select que la
   * nombre responden 42703.
   */
  sinOrdenArchivo?: boolean;
  /** Lectura puntual que falla (tabla + texto acumulado de la consulta). */
  fallaConsulta?: (tabla: string, texto: string) => boolean;
  /**
   * Corre ANTES de aplicar cada UPDATE (con el patch): simula que alguien
   * escribió la fila entre la lectura y el update (CAS de las notas).
   */
  antesDeUpdate?: (tabla: string, patch: Row, db: Tablas) => void;
}

/** Mini-PostgREST en memoria: filtros, `or`, embeds, orden, RPC y bitácora. */
function fakeSupabase(db: Tablas, opts: OpcionesFake = {}) {
  const log: Array<{ tabla: string; texto: string }> = [];
  const embeber = (fila: Row, sel: string): Row => {
    const out: Row = { ...fila };
    for (const campo of partirNivel0(sel)) {
      // Ruta JSON `alias:columna->>llave` (5-oct-2026: `ia_folio`).
      const j = /^(\w+):(\w+)->>(\w+)$/.exec(campo);
      if (j) {
        const [, alias, col, llave] = j;
        const doc = fila[col] as Row | null | undefined;
        const v = doc && typeof doc === 'object' ? doc[llave] : null;
        out[alias] = v == null ? null : txt(v);
        continue;
      }
      const m = /^(\w+):([\w]+)(?:!(\w+))?\((.*)\)$/s.exec(campo);
      if (!m) continue;
      const [, alias, origen, fk, interior] = m;
      let tabla = origen;
      let col = fk ?? `${origen}_id`;
      if (origen.endsWith('_id') && !fk) {
        tabla = origen.slice(0, -3);
        col = origen;
      }
      const id = fila[col];
      const rel = (db[tabla] ?? []).find((r) => r.id === id) ?? null;
      out[alias] = rel ? embeber(rel, interior) : null;
    }
    return out;
  };
  const service = {
    from(tabla: string) {
      const filtros: Array<(r: Row) => boolean> = [];
      let op: 'select' | 'update' | 'insert' | 'delete' = 'select';
      let patch: Row = {};
      let sel = '';
      let head = false;
      let limite: number | null = null;
      let rango: [number, number] | null = null;
      const orden: Array<[string, boolean]> = [];
      const entrada = { tabla, texto: '' };
      log.push(entrada);
      const marcar = (t: string) => {
        entrada.texto += ` ${t}`;
      };
      const ejecutar = (unico: boolean) => {
        if (opts.fallaLectura?.includes(tabla)) {
          return { data: null, error: { message: 'caída' }, count: null };
        }
        if (opts.fallaConsulta?.(tabla, entrada.texto)) {
          return { data: null, error: { message: 'caída' }, count: null };
        }
        if (
          opts.sinPartes &&
          (tabla === TABLA_PARTES || tabla === VISTA_CONCILIACION)
        ) {
          return {
            data: null,
            error: {
              code: '42P01',
              message: `relation ${tabla} does not exist`,
            },
            count: null,
          };
        }
        if (
          opts.sinSerieFolio &&
          ((tabla === 'factura_recibida' && /\bserie\b/.test(entrada.texto)) ||
            /factura_recibida_id\([^)]*\bserie\b/.test(entrada.texto))
        ) {
          return {
            data: null,
            error: {
              code: '42703',
              message: 'column factura_recibida.serie does not exist',
            },
            count: null,
          };
        }
        if (opts.sinOrdenArchivo && /orden_archivo/.test(entrada.texto)) {
          return {
            data: null,
            error: {
              code: '42703',
              message:
                'column movimiento_bancario.orden_archivo does not exist',
            },
            count: null,
          };
        }
        if (opts.sinPartes && /gastos_n/.test(entrada.texto)) {
          return {
            data: null,
            error: {
              code: '42703',
              message: 'column movimiento_bancario.gastos_n does not exist',
            },
            count: null,
          };
        }
        if (op === 'update' && opts.falloUpdate?.tabla === tabla) {
          return { data: null, error: opts.falloUpdate.error, count: null };
        }
        if (op === 'update') opts.antesDeUpdate?.(tabla, patch, db);
        const filas = (db[tabla] ?? []).filter((r) =>
          filtros.every((f) => f(r)),
        );
        if (op === 'update') filas.forEach((r) => Object.assign(r, patch));
        let out = filas.map((r) => embeber(r, sel));
        for (const [col, asc] of [...orden].reverse()) {
          out.sort((a, b) => (asc ? 1 : -1) * cmp(a[col], b[col]));
        }
        const total = out.length;
        if (rango) out = out.slice(rango[0], rango[1] + 1);
        if (limite != null) out = out.slice(0, limite);
        if (opts.maxFilas != null) out = out.slice(0, opts.maxFilas);
        if (head) return { data: null, error: null, count: total };
        return {
          data: unico ? (out[0] ?? null) : out,
          error: null,
          count: total,
        };
      };
      const cumple = (r: Row, cond: string): boolean => {
        const m = /^([^.]+)\.([a-z]+)\.(.*)$/s.exec(cond);
        if (!m) return false;
        const [, col, o, raw] = m;
        if (o === 'ilike') return contiene(r[col], raw);
        if (o === 'eq') return txt(r[col]) === raw;
        if (o === 'in') {
          return raw
            .replace(/^\(|\)$/g, '')
            .split(',')
            .includes(txt(r[col]));
        }
        return false;
      };
      const api: Record<string, unknown> = {
        select(s?: string, o?: { count?: string; head?: boolean }) {
          sel = s ?? '';
          head = o?.head === true;
          marcar(`select(${sel})`);
          return api;
        },
        update(p: Row) {
          op = 'update';
          patch = p;
          marcar(`update(${Object.keys(p).join(',')})`);
          return api;
        },
        eq(col: string, val: unknown) {
          marcar(`eq:${col}`);
          filtros.push((r) => r[col] === val);
          return api;
        },
        neq(col: string, val: unknown) {
          marcar(`neq:${col}`);
          filtros.push((r) => r[col] !== val);
          return api;
        },
        is(col: string, val: unknown) {
          marcar(`is:${col}`);
          filtros.push((r) => (r[col] ?? null) === val);
          return api;
        },
        in(col: string, vals: unknown[]) {
          marcar(`in:${col}`);
          filtros.push((r) => vals.includes(r[col]));
          return api;
        },
        ilike(col: string, val: string) {
          marcar(`ilike:${col}`);
          filtros.push((r) => contiene(r[col], val));
          return api;
        },
        or(cond: string) {
          marcar(`or:${cond}`);
          const partes = partirNivel0(cond);
          filtros.push((r) => partes.some((c) => cumple(r, c)));
          return api;
        },
        gte(col: string, val: unknown) {
          filtros.push((r) => cmp(r[col], val) >= 0);
          return api;
        },
        lte(col: string, val: unknown) {
          filtros.push((r) => cmp(r[col], val) <= 0);
          return api;
        },
        gt(col: string, val: unknown) {
          filtros.push((r) => cmp(r[col], val) > 0);
          return api;
        },
        lt(col: string, val: unknown) {
          filtros.push((r) => cmp(r[col], val) < 0);
          return api;
        },
        not: () => api,
        order(col: string, o?: { ascending?: boolean }) {
          orden.push([col, o?.ascending !== false]);
          return api;
        },
        range(a: number, b: number) {
          rango = [a, b];
          return api;
        },
        limit(n: number) {
          limite = n;
          return api;
        },
        abortSignal: () => api,
        maybeSingle: () => Promise.resolve(ejecutar(true)),
        single: () => Promise.resolve(ejecutar(true)),
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
          Promise.resolve(ejecutar(false)).then(res, rej),
      };
      return api;
    },
    rpc(nombre: string, args: Row) {
      log.push({ tabla: `rpc:${nombre}`, texto: JSON.stringify(args) });
      if (opts.sinPartes) {
        return Promise.resolve({
          data: null,
          error: {
            code: 'PGRST202',
            message: `Could not find the function public.${nombre}`,
          },
        });
      }
      return Promise.resolve(rpcPartes(db, nombre, args, opts.rpc));
    },
  };
  return { supabase: { service } as unknown as SupabaseService, log };
}

// ------------------------------- mundo --------------------------------

const cargo = (id: string, monto: number, extra: Row = {}): Row => ({
  id,
  cuenta_bancaria_id: CTA,
  fecha: '2026-09-24',
  tipo: 'CARGO',
  monto,
  monto_bruto: null,
  comision_monto: null,
  descripcion: 'SPEI ENVIADO SAESA',
  referencia: null,
  notas: null,
  conciliado: false,
  gasto_id: null,
  cobro_id: null,
  cobro_grupo_id: null,
  clasificacion_id: null,
  ingreso_id: null,
  reverso_de_id: null,
  origen: 'IMPORTADO',
  created_at: '2026-09-30T18:00:00Z',
  ...extra,
});

const saesa = (
  id: string,
  monto: number,
  folio: number,
  extra: Row = {},
): Row => ({
  id,
  monto,
  moneda: 'MXN',
  fecha_gasto: '2026-09-20',
  medio_pago: 'TRANSFERENCIA',
  categoria: 'OPERACIONES',
  conciliado: false,
  tc_gasto: null,
  tarjeta_terminacion: null,
  lugar: null,
  notas: `Pago VIP SAESA\nvuelo #${folio}`,
  folio_ticket: null,
  vuelo_id: `v-${folio}`,
  escala_id: null,
  aeronave_id: folio === 319 ? 'av-vgv' : 'av-n41',
  proveedor_id: null,
  usuario_captura_id: 'u-jimmy',
  ...extra,
});

function mundo(extra: Partial<Tablas> = {}): Tablas {
  return {
    cuenta_bancaria: [
      {
        id: CTA,
        alias: 'GASTOS GNRAL',
        banco: 'Scotiabank',
        moneda: 'MXN',
        tipo: 'BANCO',
      },
      {
        id: CTA_USD,
        alias: 'USD',
        banco: 'Scotiabank',
        moneda: 'USD',
        tipo: 'BANCO',
      },
    ],
    aeronave: [
      { id: 'av-n41', matricula: 'N4142R' },
      { id: 'av-vgv', matricula: 'XA-VGV' },
    ],
    vuelo: [315, 318, 319, 321, 322, 326, 236].map((f) => ({
      id: `v-${f}`,
      folio: f,
      aeronave_id: f === 319 ? 'av-vgv' : 'av-n41',
    })),
    usuario: [{ id: 'u-jimmy', nombre: 'Jimmy Chi' }],
    proveedor: [{ id: 'p-asur', nombre: 'ASUR Cancún' }],
    escala: [],
    gasto_reparto: [],
    tarjeta_corporativa: [],
    conciliacion_clasificacion: [
      { id: 'cl-comision', nombre: 'Comisión del banco', activo: true },
    ],
    gasto: [
      saesa('g315', 2801.4, 315),
      saesa('g319', 2801.4, 319),
      saesa('g326', 2801.4, 326),
      saesa('g236', 2801.4, 236, { fecha_gasto: '2026-09-14' }),
      saesa('g318', 2231.37, 318),
      saesa('g321', 2231.38, 321),
      saesa('g322', 2231.37, 322),
    ],
    movimiento_bancario: [
      cargo('m8404', 8404.2),
      cargo('m4462', 4462.75),
      cargo('m4462b', 4462.75),
      cargo('m2231', 2231.38),
    ],
    ...extra,
  };
}

function armar(db: Tablas, opts: OpcionesFake = {}) {
  if (!opts.sinPartes) sembrarPartes(db);
  const f = fakeSupabase(db, opts);
  const generateTablaXlsx = jest.fn().mockResolvedValue(Buffer.from('xlsx'));
  const svc = new ConciliacionService(
    { get: () => '' } as unknown as ConstructorParameters<
      typeof ConciliacionService
    >[0],
    f.supabase,
    { generateTablaXlsx } as unknown as PyservicesService,
    { registrar: jest.fn() } as unknown as IaUsoService,
  );
  return { svc, db, log: f.log, generateTablaXlsx };
}

const mov = (db: Tablas, id: string) =>
  db.movimiento_bancario.find((m) => m.id === id)!;
const gasto = (db: Tablas, id: string) => db.gasto.find((g) => g.id === id)!;
const partesDe = (db: Tablas, movId: string) =>
  (db[TABLA_PARTES] ?? []).filter((p) => p.movimiento_id === movId);

const error = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  if (!e) throw new Error('se esperaba un error');
  const r = (e as { getResponse?: () => unknown }).getResponse?.() as
    | { error?: string; message?: string; details?: Row }
    | undefined;
  return { e, code: r?.error, message: r?.message, details: r?.details };
};

// =====================================================================
describe('linkGastos — un SPEI paga VARIOS gastos (caso SAESA)', () => {
  it('8,404.20 = 3 × 2,801.40: 3 partes, espejo null, gastos_n 3 y los 3 gastos cubiertos', async () => {
    const { svc, db } = armar(mundo());
    const r = (await svc.linkGastos(
      'm8404',
      ['g315', 'g319', 'g326'],
      USER,
    )) as Row;

    expect(mov(db, 'm8404')).toMatchObject({
      gasto_id: null,
      gastos_n: 3,
      conciliado: true,
      updated_by: USER,
    });
    expect(
      partesDe(db, 'm8404').map((p) => [p.gasto_id, p.monto_parte, p.moneda]),
    ).toEqual([
      ['g315', 2801.4, 'MXN'],
      ['g319', 2801.4, 'MXN'],
      ['g326', 2801.4, 'MXN'],
    ]);
    for (const id of ['g315', 'g319', 'g326']) {
      expect(gasto(db, id)).toMatchObject({
        conciliado: true,
        updated_by: USER,
      });
    }
    // El TS NO escribió `conciliado` ni `tc_gasto` (lo hizo la «BD»): un
    // gasto fuera del lote ni se tocó.
    expect(gasto(db, 'g236')).not.toHaveProperty('updated_by');
    // Respuesta: la fila + gastos_estado; con varias partes, planos null.
    expect(r).toMatchObject({
      id: 'm8404',
      gastos_n: 3,
      gasto_conciliado: null,
      monto_vinculado: null,
      faltante: null,
    });
    expect(r.gastos_estado).toEqual([
      expect.objectContaining({
        gasto_id: 'g315',
        monto_parte: 2801.4,
        moneda: 'MXN',
        gasto_conciliado: true,
        monto_vinculado: 2801.4,
        faltante: 0,
      }),
      expect.objectContaining({ gasto_id: 'g319', gasto_conciliado: true }),
      expect.objectContaining({ gasto_id: 'g326', gasto_conciliado: true }),
    ]);
  });

  it('4,462.75 = 2 × 2,231.37 (factura 2,231.375): cuadra con diferencia 0.01 ≤ 0.02', async () => {
    const { svc, db } = armar(mundo());
    await svc.linkGastos('m4462', ['g318', 'g322'], USER);
    expect(partesDe(db, 'm4462').map((p) => p.monto_parte)).toEqual([
      2231.37, 2231.37,
    ]);
    // El centavo NO se le carga a ningún gasto: vive en gastos_diferencia.
    expect(gasto(db, 'g318').monto).toBe(2231.37);
    const lista = await svc.list({ limit: 100, offset: 0 });
    const fila = lista.data.find((m) => m.id === 'm4462')!;
    expect(fila).toMatchObject({
      gastos_n: 2,
      gastos_suma: 4462.74,
      gastos_diferencia: 0.01,
    });
  });

  it('CARGO_NO_CUADRA: 2 × 2,801.40 contra 8,404.20 ⇒ 409 con los números y NADA escrito', async () => {
    const { svc, db, log } = armar(mundo());
    const r = await error(svc.linkGastos('m8404', ['g315', 'g319'], USER));
    expect(r.e).toBeInstanceOf(ConflictException);
    expect(r.code).toBe('CARGO_NO_CUADRA');
    expect(r.message).toBe(
      'Los 2 gastos suman $5,602.80 y el cargo es de $8,404.20: faltan $2,801.40 (se acepta hasta $0.02 de diferencia). Revisa qué gastos paga este cargo.',
    );
    expect(r.details).toEqual({
      monto_cargo: 8404.2,
      suma_gastos: 5602.8,
      diferencia: 2801.4,
      tolerancia: 0.02,
      moneda: 'MXN',
      gastos: [
        { id: 'g315', monto: 2801.4, faltante: 2801.4 },
        { id: 'g319', monto: 2801.4, faltante: 2801.4 },
      ],
    });
    expect(partesDe(db, 'm8404')).toEqual([]);
    expect(log.some((q) => q.tabla.startsWith('rpc:'))).toBe(false);
  });

  it('LOTE_MONEDA_DISTINTA: un gasto en USD en un cargo MXN', async () => {
    const db = mundo();
    db.gasto.push(saesa('g-usd', 150, 315, { moneda: 'USD' }));
    const { svc } = armar(db);
    const r = await error(svc.linkGastos('m8404', ['g315', 'g-usd'], USER));
    expect(r.code).toBe('LOTE_MONEDA_DISTINTA');
    expect(r.details).toEqual({
      gasto_id: 'g-usd',
      moneda_gasto: 'USD',
      moneda_cuenta: 'MXN',
    });
    expect(r.message).toContain('está en USD');
  });

  it('GASTO_YA_CUBIERTO en un lote: forma de siempre + details.gasto_id', async () => {
    const { svc } = armar(mundo());
    await svc.link('m2231', 'g321', USER);
    const r = await error(svc.linkGastos('m4462', ['g318', 'g321'], USER));
    expect(r.code).toBe('GASTO_YA_CUBIERTO');
    expect(r.details).toMatchObject({
      motivo: 'GASTO_YA_CUBIERTO',
      gasto_id: 'g321',
      monto_gasto: 2231.38,
      suma_ligada: 2231.38,
      movimientos: [
        expect.objectContaining({
          id: 'm2231',
          monto: 2231.38,
          monto_parte: 2231.38,
        }),
      ],
    });
    expect(r.message).toContain('Ese gasto ya está cubierto');
  });

  it('gasto inexistente o repetido ⇒ 400 LOTE_INVALIDO; un ABONO ⇒ 400 SOLO_CARGOS', async () => {
    const db = mundo();
    db.movimiento_bancario.push(cargo('abono', 5602.8, { tipo: 'ABONO' }));
    const { svc } = armar(db);
    const a = await error(svc.linkGastos('m8404', ['g315', 'no-existe'], USER));
    expect(a.e).toBeInstanceOf(BadRequestException);
    expect(a.code).toBe('LOTE_INVALIDO');
    expect(a.details).toEqual({ faltan: ['no-existe'] });
    const b = await error(svc.linkGastos('m8404', ['g315', 'g315'], USER));
    expect(b.code).toBe('LOTE_INVALIDO');
    const c = await error(svc.linkGastos('abono', ['g315', 'g319'], USER));
    expect(c.code).toBe('SOLO_CARGOS');
    const d = await error(svc.linkGastos('no-mov', ['g315', 'g319'], USER));
    expect(d.e).toBeInstanceOf(NotFoundException);
  });

  it('gasto_ids de UN elemento = la liga de siempre (planos con el estado)', async () => {
    const { svc, db } = armar(mundo());
    const r = (await svc.linkGastos('m2231', ['g321'], USER)) as Row;
    expect(mov(db, 'm2231')).toMatchObject({ gasto_id: 'g321', gastos_n: 1 });
    expect(r).toMatchObject({
      gasto_conciliado: true,
      monto_vinculado: 2231.38,
      faltante: 0,
    });
    expect(r.gastos_estado).toHaveLength(1);
  });
});

describe('cambiar o quitar un lote', () => {
  it('panel VIEJO: «Vincular gasto» (un gasto_id) sobre un lote ⇒ 409 MOVIMIENTO_CON_LOTE sin tocar nada', async () => {
    const { svc, db } = armar(mundo());
    await svc.linkGastos('m8404', ['g315', 'g319', 'g326'], USER);
    const r = await error(svc.link('m8404', 'g236', USER));
    expect(r.code).toBe('MOVIMIENTO_CON_LOTE');
    expect(r.message).toBe(
      'Este cargo ya paga 3 gastos: desvincúlalos primero desde Conciliación (recarga la página) y vuelve a vincularlo.',
    );
    expect(r.details).toMatchObject({ movimiento_id: 'm8404', gastos_n: 3 });
    expect(partesDe(db, 'm8404')).toHaveLength(3);
    // Aunque el id sea uno de los suyos: cambiar 3 por 1 no se hace por aquí.
    expect((await error(svc.link('m8404', 'g315', USER))).code).toBe(
      'MOVIMIENTO_CON_LOTE',
    );
  });

  it('desligar TODO (gasto_id null): 0 partes, los 3 gastos vuelven a pendientes', async () => {
    const { svc, db } = armar(mundo());
    await svc.linkGastos('m8404', ['g315', 'g319', 'g326'], USER);
    const r = (await svc.link('m8404', null, USER)) as Row;
    expect(partesDe(db, 'm8404')).toEqual([]);
    expect(mov(db, 'm8404')).toMatchObject({
      gasto_id: null,
      gastos_n: 0,
      conciliado: false,
    });
    for (const id of ['g315', 'g319', 'g326']) {
      expect(gasto(db, id).conciliado).toBe(false);
    }
    expect(r).toMatchObject({
      gastos_estado: [],
      gasto_conciliado: null,
      monto_vinculado: null,
      faltante: null,
    });
  });

  it('desligar un movimiento SIN partes no le quita su clasificación', async () => {
    const db = mundo();
    db.movimiento_bancario.push(
      cargo('m-com', 7, { conciliado: true, clasificacion_id: 'cl-comision' }),
    );
    const { svc } = armar(db);
    await svc.link('m-com', null, USER);
    expect(mov(db, 'm-com')).toMatchObject({
      conciliado: true,
      clasificacion_id: 'cl-comision',
    });
  });

  it('reemplazo [A] → [A, B]: las partes de ESTE cargo no cuentan (no rebota)', async () => {
    const db = mundo({
      movimiento_bancario: [cargo('mx', 1000.5)],
      gasto: [saesa('gA', 1000, 315), saesa('gB', 0.5, 319)],
    });
    const { svc } = armar(db);
    await svc.link('mx', 'gA', USER);
    expect(gasto(db, 'gA').conciliado).toBe(true);
    await svc.linkGastos('mx', ['gA', 'gB'], USER);
    expect(partesDe(db, 'mx').map((p) => [p.gasto_id, p.monto_parte])).toEqual([
      ['gA', 1000],
      ['gB', 0.5],
    ]);
    expect(mov(db, 'mx')).toMatchObject({ gastos_n: 2, gasto_id: null });
  });

  it('re-ligar EXACTAMENTE el mismo lote es un no-op (ni bitácora del gasto)', async () => {
    const { svc, db } = armar(mundo());
    await svc.linkGastos('m8404', ['g315', 'g319', 'g326'], USER);
    gasto(db, 'g315').updated_by = 'otro';
    await svc.linkGastos('m8404', ['g315', 'g319', 'g326'], 'user-2');
    expect(gasto(db, 'g315').updated_by).toBe('otro');
    expect(partesDe(db, 'm8404')).toHaveLength(3);
  });

  it('clasificar un lote ⇒ 409; «Quitar clasificación» lo deja conciliado', async () => {
    const { svc, db } = armar(mundo());
    await svc.linkGastos('m8404', ['g315', 'g319', 'g326'], USER);
    await expect(
      svc.clasificarMovimiento('m8404', 'cl-comision', undefined, USER),
    ).rejects.toBeInstanceOf(ConflictException);
    await svc.clasificarMovimiento('m8404', null, 'nota', USER);
    expect(mov(db, 'm8404')).toMatchObject({ conciliado: true, gastos_n: 3 });
  });
});

describe('errores de la BD (carrera) y la migración a medias', () => {
  it('CARGO_NO_CUADRA de la RPC (hint + detail JSON) ⇒ 409 con los details de la BD', async () => {
    const { svc } = armar(mundo(), {
      rpc: {
        fallo: () =>
          errorBd(
            'CARGO_NO_CUADRA',
            'los 3 gastos suman 8404.17 y el cargo es de 8404.20 (diferencia 0.03, tolerancia 0.03)',
            {
              monto_cargo: 8404.2,
              suma_gastos: 8404.1,
              diferencia: 0.1,
              tolerancia: 0.03,
              moneda: 'MXN',
            },
          ),
      },
    });
    const r = await error(
      svc.linkGastos('m8404', ['g315', 'g319', 'g326'], USER),
    );
    expect(r.code).toBe('CARGO_NO_CUADRA');
    expect(r.details).toMatchObject({ suma_gastos: 8404.1, diferencia: 0.1 });
    expect(r.message).toContain('$8,404.10');
  });

  it.each([
    ['MOVIMIENTO_YA_LIGADO'],
    ['REVERSO_INVALIDO'],
    ['CARGO_EXCEDIDO'],
    ['LOTE_SOLO_API_NUEVO'],
    // Antes caían a un 500 técnico (revisión 2-oct-2026).
    ['PARTES_INCOHERENTES'],
    ['CARGO_LIGADO'],
  ] as const)(
    '%s de la BD ⇒ 409 con el texto del helper (nunca el de la BD con uuid crudos)',
    async (codigo) => {
      const crudo =
        'texto de la base con el cargo 9a1b2c3d-1111-4222-8333-444455556666';
      const { svc } = armar(mundo(), {
        rpc: { fallo: () => errorBd(codigo, crudo, { x: 1 }) },
      });
      const r = await error(
        svc.linkGastos('m8404', ['g315', 'g319', 'g326'], USER),
      );
      expect(r.e).toBeInstanceOf(ConflictException);
      expect(r.code).toBe(codigo);
      expect(r.message).toBe(mensajeErrorPartes(codigo, { x: 1 }));
      expect(r.message).not.toContain('9a1b2c3d');
      expect(r.details).toMatchObject({ movimiento_id: 'm8404', x: 1 });
    },
  );

  it('PARTES_INCOHERENTES del camino directo (ventana de la sonda) ⇒ 409 «el cargo cambió», no un 500', async () => {
    const { svc } = armar(mundo(), {
      sinPartes: true,
      falloUpdate: {
        tabla: 'movimiento_bancario',
        error: errorBd(
          'PARTES_INCOHERENTES',
          'el cargo m8404 quedó con sus gastos a medias (conciliado)',
          { movimiento_id: 'm8404', motivo: 'conciliado' },
        ),
      },
    });
    const r = await error(svc.link('m8404', null, USER));
    expect(r.e).toBeInstanceOf(ConflictException);
    expect(r.code).toBe('PARTES_INCOHERENTES');
    expect(r.message).toBe(MENSAJE_CARGO_CAMBIO);
  });

  it('LOTE_INVALIDO de la BD ⇒ 400 con el texto de siempre (sin el uuid del gasto)', async () => {
    const { svc } = armar(mundo(), {
      rpc: {
        fallo: () =>
          errorBd(
            'LOTE_INVALIDO',
            'el gasto 9a1b2c3d-1111-4222-8333-444455556666 no existe',
            { gasto_id: '9a1b2c3d-1111-4222-8333-444455556666' },
          ),
      },
    });
    const r = await error(
      svc.linkGastos('m8404', ['g315', 'g319', 'g326'], USER),
    );
    expect(r.e).toBeInstanceOf(BadRequestException);
    expect(r.code).toBe('LOTE_INVALIDO');
    expect(r.message).toBe(mensajeLoteInvalido('NO_EXISTE'));
  });

  it('GASTO_YA_CUBIERTO de la BD: details.motivo MONEDA_DISTINTA gana aunque el texto no diga MONEDA', async () => {
    const { svc } = armar(mundo(), {
      rpc: {
        fallo: () =>
          errorBd('GASTO_YA_CUBIERTO', 'el gasto g315 ya está cubierto', {
            motivo: 'MONEDA_DISTINTA',
            gasto_id: 'g315',
          }),
      },
    });
    const r = await error(
      svc.linkGastos('m8404', ['g315', 'g319', 'g326'], USER),
    );
    expect(r.code).toBe('GASTO_YA_CUBIERTO');
    expect(r.details).toMatchObject({
      motivo: 'MONEDA_DISTINTA',
      gasto_id: 'g315',
    });
  });

  it('GASTO_YA_CUBIERTO de G con el gasto ya cubierto 1 ↔ 1 en otra moneda (carrera) ⇒ motivo MONEDA_DISTINTA', async () => {
    const db = mundo();
    const { svc } = armar(db, {
      rpc: {
        // Mientras se pre-validaba, otro cargo (cuenta USD) tomó g315 1 ↔ 1.
        fallo: () => {
          db[TABLA_PARTES].push({
            movimiento_id: 'm-usd',
            gasto_id: 'g315',
            monto_parte: 150,
            moneda: 'USD',
            created_at: '2026-10-02T00:00:00Z',
          });
          return errorBd(
            'GASTO_YA_CUBIERTO',
            'el gasto g315 ya está cubierto por otros cargos (0.00 de 2801.40)',
            { motivo: 'GASTO_YA_CUBIERTO', gasto_id: 'g315' },
          );
        },
      },
    });
    const r = await error(
      svc.linkGastos('m8404', ['g315', 'g319', 'g326'], USER),
    );
    expect(r.code).toBe('GASTO_YA_CUBIERTO');
    expect(r.details).toMatchObject({
      motivo: 'MONEDA_DISTINTA',
      gasto_id: 'g315',
    });
  });

  it('RPC fuera del schema cache (PGRST202) ⇒ 503 CONCILIACION_PARTES_NO_DISPONIBLE', async () => {
    const { svc } = armar(mundo(), {
      rpc: {
        fallo: () => ({
          code: 'PGRST202',
          message:
            'Could not find the function public.conciliacion_ligar_cargo_gastos',
        }),
      },
    });
    const r = await error(
      svc.linkGastos('m8404', ['g315', 'g319', 'g326'], USER),
    );
    expect(r.e).toBeInstanceOf(ServiceUnavailableException);
    expect(r.code).toBe('CONCILIACION_PARTES_NO_DISPONIBLE');
  });

  it('42883 «operator does not exist» (incidente 15-sep) ⇒ 500 con su texto real y en el log, NO 503', async () => {
    const { svc } = armar(mundo(), {
      rpc: {
        fallo: () => ({
          code: '42883',
          message: 'operator does not exist: public.moneda = text',
        }),
      },
    });
    const logError = jest
      .spyOn((svc as unknown as { logger: Logger }).logger, 'error')
      .mockImplementation(() => undefined);
    const r = await error(
      svc.linkGastos('m8404', ['g315', 'g319', 'g326'], USER),
    );
    expect(r.e).not.toBeInstanceOf(HttpException);
    expect((r.e as Error).message).toBe(
      'operator does not exist: public.moneda = text',
    );
    expect(logError).toHaveBeenCalledTimes(1);
    expect(String(logError.mock.calls[0][0])).toContain('42883');
    expect(String(logError.mock.calls[0][0])).toContain(
      'operator does not exist: public.moneda = text',
    );
  });

  it('42883 que NOMBRA la RPC ⇒ 503 (y el error real queda en el log)', async () => {
    const { svc } = armar(mundo(), {
      rpc: {
        fallo: () => ({
          code: '42883',
          message:
            'function public.conciliacion_ligar_cargo_gastos(uuid, uuid[], uuid) does not exist',
        }),
      },
    });
    const logError = jest
      .spyOn((svc as unknown as { logger: Logger }).logger, 'error')
      .mockImplementation(() => undefined);
    const r = await error(
      svc.linkGastos('m8404', ['g315', 'g319', 'g326'], USER),
    );
    expect(r.e).toBeInstanceOf(ServiceUnavailableException);
    expect(r.code).toBe('CONCILIACION_PARTES_NO_DISPONIBLE');
    expect(String(logError.mock.calls[0][0])).toContain(
      'conciliacion_ligar_cargo_gastos',
    );
  });

  it('un error ajeno de la RPC sube tal cual (500)', async () => {
    const { svc } = armar(mundo(), {
      rpc: { fallo: () => ({ code: '57014', message: 'canceling statement' }) },
    });
    const r = await error(svc.link('m2231', 'g321', USER));
    expect(r.e).not.toBeInstanceOf(ConflictException);
    expect((r.e as Error).message).toBe('canceling statement');
  });
});

describe('lectores', () => {
  const conLotes = async () => {
    const w = armar(mundo());
    await w.svc.linkGastos('m8404', ['g315', 'g319', 'g326'], USER);
    await w.svc.linkGastos('m4462', ['g318', 'g322'], USER);
    await w.svc.link('m2231', 'g321', USER);
    return w;
  };

  it('GET movimientos: gastos[] con la parte, nota y vuelo; suma y diferencia', async () => {
    const { svc } = await conLotes();
    const lista = await svc.list({ limit: 100, offset: 0 });
    const lote = lista.data.find((m) => m.id === 'm8404')!;
    expect(lote).toMatchObject({
      gasto_id: null,
      gasto: null,
      gastos_n: 3,
      gastos_suma: 8404.2,
      gastos_diferencia: 0,
    });
    const gastos = lote.gastos as Row[];
    expect(gastos.map((g) => g.id)).toEqual(['g315', 'g319', 'g326']);
    expect(gastos[0]).toMatchObject({
      monto: 2801.4,
      moneda: 'MXN',
      categoria: 'OPERACIONES',
      lugar: null,
      notas_primera_linea: 'Pago VIP SAESA',
      monto_parte: 2801.4,
      moneda_parte: 'MXN',
      monto_vinculado: 2801.4,
      faltante: 0,
      vuelo: { folio: 315 },
    });
    expect(gastos[0]).not.toHaveProperty('notas');
    // UNA parte: el espejo de siempre y gastos[] con ella.
    const uno = lista.data.find((m) => m.id === 'm2231')!;
    expect(uno).toMatchObject({
      gasto_id: 'g321',
      gastos_n: 1,
      gastos_diferencia: 0,
    });
    expect((uno.gastos as Row[]).map((g) => g.id)).toEqual(['g321']);
    // Sin partes: lista vacía, sin suma ni diferencia.
    const libre = lista.data.find((m) => m.id === 'm4462b')!;
    expect(libre).toMatchObject({
      gastos: [],
      gastos_suma: null,
      gastos_diferencia: null,
    });
  });

  it('si la lectura de partes falla, la lista sale SIN gastos[] (nunca a medias)', async () => {
    const w = await conLotes();
    const { svc } = armar(w.db, { fallaLectura: [TABLA_PARTES] });
    const lista = await svc.list({ limit: 100, offset: 0 });
    const lote = lista.data.find((m) => m.id === 'm8404')!;
    expect(lote.gastos_n).toBe(3);
    expect(lote).not.toHaveProperty('gastos');
    expect(lote).not.toHaveProperty('gastos_diferencia');
  });

  it('resumen: diferencia_lotes = Σ de los lotes de la cuenta (el centavo de SAESA)', async () => {
    const { svc } = await conLotes();
    const r = await svc.resumen();
    const gnral = r.find((c) => c.cuenta_bancaria_id === CTA)!;
    expect(gnral).toMatchObject({ diferencia_lotes: 0.01, conciliados: 3 });
  });

  it('resumen PAGINADO (revisión del lote 2): con max-rows 1000, 1,050 movimientos cuentan TODOS', async () => {
    // Prod el 14-oct: 999 movimientos. La vista por default (sin fechas) lee
    // la tabla entera y PostgREST corta en 1000 SIN avisar: con la fila
    // 1,001 las tarjetas salían de un subconjunto.
    const db = mundo();
    const extra = Array.from({ length: 1046 }, (_, i) =>
      cargo(`mx-${String(i).padStart(4, '0')}`, 100 + i, {
        conciliado: i % 3 === 0,
      }),
    );
    db.movimiento_bancario.push(...extra);
    const pendientes = db.movimiento_bancario.filter((m) => !m.conciliado);
    const montoPendiente =
      Math.round(pendientes.reduce((a, m) => a + Number(m.monto), 0) * 100) /
      100;
    const { svc, log } = armar(db, { maxFilas: 1000 });
    const r = await svc.resumen();
    const gnral = r.find((c) => c.cuenta_bancaria_id === CTA)!;
    expect(gnral.total).toBe(1050);
    expect(gnral.pendientes).toBe(pendientes.length);
    expect(gnral.conciliados).toBe(1050 - pendientes.length);
    expect(gnral.monto_pendiente).toBe(montoPendiente);
    // Ordenada por la PK y con `range` (páginas que no se pisan).
    const lecturas = log.filter(
      (l) =>
        l.tabla === 'movimiento_bancario' &&
        l.texto.includes('select(id, cuenta_bancaria_id'),
    );
    expect(lecturas.length).toBeGreaterThanOrEqual(2);
  });

  it('resumen: al llegar al tope (20,000) ⇒ 400 RESUMEN_MUY_GRANDE, jamás un total recortado', async () => {
    const db = mundo();
    db.movimiento_bancario.push(
      ...Array.from({ length: 20_000 }, (_, i) =>
        cargo(`tope-${String(i).padStart(5, '0')}`, 10, { conciliado: true }),
      ),
    );
    const { svc } = armar(db, { maxFilas: 1000 });
    const { e, code, message } = await error(svc.resumen());
    expect(e).toBeInstanceOf(BadRequestException);
    expect(code).toBe('RESUMEN_MUY_GRANDE');
    expect(message).toBe(MENSAJE_RESUMEN_MUY_GRANDE);
    expect(message).toBe(
      'El periodo trae más de 20,000 movimientos del banco: elige un rango de fechas más corto para ver el resumen por cuenta.',
    );
  });

  it('Excel: «Conciliado con» nombra los 3 gastos y «Matrícula» une las del lote', async () => {
    const { svc, generateTablaXlsx } = await conLotes();
    await svc.reporteXlsx(CTA, '2026-09-01', '2026-09-30', 'todos');
    const llamada = generateTablaXlsx.mock.calls[0] as unknown[];
    const { filas } = llamada[0] as {
      filas: unknown[][];
    };
    const de = (monto: number) => filas.filter((f) => f[4] === monto);
    const lote = de(8404.2)[0];
    expect(lote[3]).toBe('N4142R + XA-VGV');
    expect(lote[7]).toBe(
      '3 gastos: Operaciones · vuelo #315 ($2,801.40) · Operaciones · vuelo #319 ($2,801.40) · Operaciones · vuelo #326 ($2,801.40)',
    );
    const conCentavo = de(4462.75).find((f) => f[6] === 'Conciliado')!;
    expect(conCentavo[7]).toBe(
      '2 gastos: Operaciones · vuelo #318 ($2,231.37) · Operaciones · vuelo #322 ($2,231.37) · diferencia $0.01',
    );
    // UNA parte: el texto de siempre.
    expect(de(2231.38)[0][7]).toBe('Gasto Operaciones · vuelo #321');
  });

  it('gastos sin banco / candidatos: lo vinculado es la PARTE, no el |monto| del SPEI', async () => {
    const db = mundo({
      movimiento_bancario: [cargo('m-parcial', 1000)],
      gasto: [saesa('g-grande', 2801.4, 315)],
    });
    const { svc } = armar(db);
    await svc.link('m-parcial', 'g-grande', USER);
    const r = await svc.gastosSinBanco('2026-09-01', '2026-09-30');
    expect(r.data.find((g) => g.id === 'g-grande')).toMatchObject({
      monto_vinculado: 1000,
      faltante: 1801.4,
      parcial: true,
    });
  });
});

describe('GET movimientos/:id/gastos-candidatos', () => {
  it('sin búsqueda: ±30 días, los que cuadran primero, luego monto y fecha', async () => {
    const db = mundo();
    db.gasto.push(
      saesa('g-viejo', 2231.38, 315, { fecha_gasto: '2026-08-01' }),
    );
    const { svc } = armar(db);
    const r = await svc.gastosCandidatosDeMovimiento('m2231', {});
    expect(r.movimiento).toEqual({
      id: 'm2231',
      fecha: '2026-09-24',
      monto: 2231.38,
      moneda: 'MXN',
    });
    expect(r.ventana).toEqual({ desde: '2026-08-25', hasta: '2026-10-24' });
    const ids = r.candidatos.map((c) => c.id);
    expect(ids).not.toContain('g-viejo');
    // Cuadran (|monto − cargo| ≤ 1.00): el exacto, luego los de un centavo.
    expect(ids.slice(0, 3)).toEqual(['g321', 'g318', 'g322']);
    expect(r.candidatos[0]).toMatchObject({
      nota: 'Pago VIP SAESA',
      vuelo_folio: 321,
      capturado_por: 'Jimmy Chi',
      matricula: 'N4142R',
      monto_vinculado: 0,
      faltante: 2231.38,
    });
    expect(r.truncado).toBe(false);
  });

  it('candado_mes_vuelo (0.0.76, invariante 74): la regla del 409 FUERA_DEL_MES_DEL_VUELO viaja en la ficha; solo con candado', async () => {
    const db = mundo();
    // El vuelo #321 a las 22:30 Cancún del 31-ago (03:30Z del 1-sep): agosto.
    const v321 = db.vuelo.find((v) => v.id === 'v-321');
    if (v321) v321.fecha_vuelo = '2026-09-01T03:30:00Z';
    const v318 = db.vuelo.find((v) => v.id === 'v-318');
    if (v318) v318.fecha_vuelo = '2026-09-20T15:00:00Z';
    // El pago al vendedor no tiene candado (ningún libro lo lee por fecha).
    const g318 = db.gasto.find((g) => g.id === 'g318');
    if (g318) g318.categoria = 'COMISION_VENDEDOR';
    const { svc, log } = armar(db);
    const r = await svc.gastosCandidatosDeMovimiento('m2231', {});
    const de = (id: string) => r.candidatos.find((c) => c.id === id);
    expect(de('g321')?.candado_mes_vuelo).toEqual({
      vuelo_dia: '2026-08-31',
      vuelo_folio: 321,
    });
    // Sin fecha del vuelo o sin candado: la llave NO viaja (como tc_cruce).
    expect(de('g322')).toBeDefined();
    expect(de('g322')).not.toHaveProperty('candado_mes_vuelo');
    expect(de('g318')).toBeDefined();
    expect(de('g318')).not.toHaveProperty('candado_mes_vuelo');
    // La fecha del vuelo sale del MISMO embed de la ficha (gastoRicoCols).
    expect(
      log.some(
        (q) =>
          q.tabla === 'gasto' &&
          q.texto.includes('vuelo:vuelo!vuelo_id(folio, fecha_vuelo)'),
      ),
    ).toBe(true);
  });

  it('q con decimales ⇒ ±0.01; q entero ⇒ [q, q+1)', async () => {
    const { svc } = armar(mundo());
    const a = await svc.gastosCandidatosDeMovimiento('m8404', { q: '2801.40' });
    expect(a.candidatos.map((c) => c.id).sort()).toEqual([
      'g236',
      'g315',
      'g319',
      'g326',
    ]);
    const b = await svc.gastosCandidatosDeMovimiento('m8404', { q: '2231' });
    expect(b.candidatos.map((c) => c.id).sort()).toEqual([
      'g318',
      'g321',
      'g322',
    ]);
  });

  it('q texto: nota, lugar, folio del ticket o PROVEEDOR (consulta aparte)', async () => {
    const db = mundo();
    db.gasto.push(
      saesa('g-asur', 500, 315, { notas: 'TUA', proveedor_id: 'p-asur' }),
      saesa('g-ticket', 600, 315, { notas: null, folio_ticket: 'SAE-77' }),
    );
    const { svc, log } = armar(db);
    const r = await svc.gastosCandidatosDeMovimiento('m8404', { q: 'saesa' });
    expect(r.candidatos.map((c) => c.id)).toContain('g315');
    expect(r.candidatos.map((c) => c.id)).not.toContain('g-asur');
    const t = await svc.gastosCandidatosDeMovimiento('m8404', { q: 'SAE-77' });
    expect(t.candidatos.map((c) => c.id)).toEqual(['g-ticket']);
    const p = await svc.gastosCandidatosDeMovimiento('m8404', { q: 'asur' });
    expect(p.candidatos.map((c) => c.id)).toEqual(['g-asur']);
    expect(
      log.some(
        (q) =>
          q.tabla === 'gasto' && q.texto.includes('proveedor_id.in.(p-asur)'),
      ),
    ).toBe(true);
  });

  it('q con el FOLIO de la factura («AI-7351», «ai 7351», «7351»): la principal, la puente y el ticket (4-nov-2026)', async () => {
    const db = mundo({
      factura_recibida: [
        { id: 'fr-ai', serie: 'AI', folio: '7351', uuid_fiscal: 'uuid-ai' },
        { id: 'fr-otra', serie: 'AI', folio: '7388', uuid_fiscal: 'uuid-otra' },
      ],
      gasto_factura_recibida: [
        { gasto_id: 'g326', factura_recibida_id: 'fr-ai', created_at: null },
        { gasto_id: 'g319', factura_recibida_id: 'fr-otra', created_at: null },
      ],
    });
    Object.assign(gasto(db, 'g315'), { factura_recibida_id: 'fr-ai' });
    // Un ticket que TERMINA en 7351: solo lo trae la búsqueda numérica.
    Object.assign(gasto(db, 'g318'), { folio_ticket: 'T-17351' });
    const { svc, log } = armar(db);
    const a = await svc.gastosCandidatosDeMovimiento('m8404', { q: 'AI-7351' });
    expect(a.candidatos.map((c) => c.id).sort()).toEqual(['g315', 'g326']);
    expect(
      log.some(
        (q) =>
          q.tabla === 'gasto' &&
          q.texto.includes('factura_recibida_id.in.(fr-ai)') &&
          q.texto.includes('id.in.(g326)'),
      ),
    ).toBe(true);
    const b = await svc.gastosCandidatosDeMovimiento('m8404', { q: 'ai 7351' });
    expect(b.candidatos.map((c) => c.id).sort()).toEqual(['g315', 'g326']);
    // Solo la serie («AI») no es un folio: no trae nada por factura.
    const c = await svc.gastosCandidatosDeMovimiento('m8404', { q: 'AI' });
    expect(c.candidatos.map((x) => x.id)).not.toContain('g315');
    // ENTERO: los del monto [7351, 7352) (ninguno) MÁS los folios que
    // terminan en 7351 (la factura, su puente y el ticket).
    const n = await svc.gastosCandidatosDeMovimiento('m8404', { q: '7351' });
    expect(n.candidatos.map((x) => x.id).sort()).toEqual([
      'g315',
      'g318',
      'g326',
    ]);
    // «2801» sigue trayendo los de $2,801.40 (ningún folio termina así).
    const m = await svc.gastosCandidatosDeMovimiento('m8404', { q: '2801' });
    expect(m.candidatos.map((x) => x.id).sort()).toEqual([
      'g236',
      'g315',
      'g319',
      'g326',
    ]);
  });

  it('folio de factura SIN la sonda serie/folio: la búsqueda sigue como antes', async () => {
    const db = mundo({
      factura_recibida: [
        { id: 'fr-ai', serie: 'AI', folio: '7351', uuid_fiscal: 'uuid-ai' },
      ],
    });
    Object.assign(gasto(db, 'g315'), { factura_recibida_id: 'fr-ai' });
    const { svc } = armar(db, { sinSerieFolio: true });
    const a = await svc.gastosCandidatosDeMovimiento('m8404', { q: 'AI-7351' });
    expect(a.candidatos).toEqual([]);
  });

  // 3-dic-2026 (API 0.0.154) · reporte de la oficina con el cargo REAL:
  // «Aún no puedo conciliar con número de factura, no los encuentra el motor
  // de búsqueda… solo los encuentra si pongo el monto». La factura está en
  // las NOTAS de los dos gastos (una factura, dos vuelos).
  describe('NÚMERO DE FACTURA en las NOTAS del gasto (caso real 7407)', () => {
    const mundo7407 = () => {
      const db = mundo();
      db.vuelo.push(
        { id: 'v-483', folio: 483, aeronave_id: 'av-n41' },
        { id: 'v-445', folio: 445, aeronave_id: 'av-n41' },
        { id: 'v-503', folio: 503, aeronave_id: 'av-n41' },
      );
      db.movimiento_bancario.push(
        cargo('m5602', 5602.8, {
          fecha: '2026-11-03',
          descripcion:
            'SCN TRANSF. INTERBANCARIA SPEI BANORTE fact vip 7407 VIP SERVICIOS AEREOS EJECUTIVO S SA',
        }),
      );
      const nov = (
        id: string,
        monto: number,
        folio: number,
        notas: string,
        fecha = '2026-11-03',
      ) => saesa(id, monto, folio, { fecha_gasto: fecha, notas });
      db.gasto.push(
        nov('g483', 2801.4, 483, 'Factura Al-7407'),
        nov('g445', 2801.4, 445, 'Factura Al - 7407'),
        nov('g503', 2801.4, 503, 'Factura AI-7415', '2026-11-09'),
        // Ruido: el número dentro de otro, como importe y junto a una fecha.
        nov('g-ruido-a', 900, 503, 'ref 174070 pago $7407.50', '2026-11-05'),
        nov(
          'g-ruido-b',
          901,
          503,
          'Pagado 07/11/2026 ticket 74071',
          '2026-11-05',
        ),
      );
      return db;
    };
    const idsDe = (r: { candidatos: Array<{ id: string }> }) =>
      r.candidatos.map((c) => c.id).sort();

    it('«7407» (solo el número) trae los DOS gastos de la factura — antes, ninguno', async () => {
      const { svc, log } = armar(mundo7407());
      const r = await svc.gastosCandidatosDeMovimiento('m5602', { q: '7407' });
      expect(idsDe(r)).toEqual(['g445', 'g483']);
      // Se leyó por las NOTAS, aparte del monto y del folio capturado.
      expect(
        log.some(
          (q) =>
            q.tabla === 'gasto' && q.texto.includes('or:notas.ilike.*7407*'),
        ),
      ).toBe(true);
      // Los dos llevan la ★ del concepto del banco (también el del guion suelto).
      expect(r.candidatos.map((c) => c.coincide_factura)).toEqual([true, true]);
      expect(r.factura_concepto).toMatchObject({
        texto: 'Factura 7407',
        pista: 'VIP',
      });
    });

    it('lo que la oficina LEE en el renglón también sirve: «Al-7407», «AI-7407», «ai 7407», «fact 7407», «Factura Al - 7407», «vip 7407»', async () => {
      const { svc } = armar(mundo7407());
      for (const q of [
        'Al-7407',
        'AI-7407',
        'ai 7407',
        'fact 7407',
        'Factura Al - 7407',
        'vip 7407',
        '#7407',
      ]) {
        const r = await svc.gastosCandidatosDeMovimiento('m5602', { q });
        expect([q, idsDe(r)]).toEqual([q, ['g445', 'g483']]);
      }
    });

    it('otro número no los trae, y el ruido (dentro de otro número, importe, fecha) nunca entra', async () => {
      const { svc } = armar(mundo7407());
      const otro = await svc.gastosCandidatosDeMovimiento('m5602', {
        q: '7415',
      });
      expect(idsDe(otro)).toEqual(['g503']);
      const nada = await svc.gastosCandidatosDeMovimiento('m5602', {
        q: '7408',
      });
      expect(nada.candidatos).toEqual([]);
    });

    it('el MONTO sigue igual («2801», «2801.40») y sin búsqueda los dos de la factura van primero', async () => {
      const { svc, log } = armar(mundo7407());
      const m = await svc.gastosCandidatosDeMovimiento('m5602', { q: '2801' });
      expect(idsDe(m)).toEqual(['g445', 'g483', 'g503']);
      const d = await svc.gastosCandidatosDeMovimiento('m5602', {
        q: '2801.40',
      });
      expect(idsDe(d)).toEqual(['g445', 'g483', 'g503']);
      // Con decimales NO es un folio: ni una lectura por notas.
      const antes = log.filter((q) =>
        q.texto.includes('notas.ilike.*2801'),
      ).length;
      expect(antes).toBe(1); // solo la de «2801» (entero)
      const sin = await svc.gastosCandidatosDeMovimiento('m5602', {});
      expect(
        sin.candidatos
          .slice(0, 2)
          .map((c) => c.id)
          .sort(),
      ).toEqual(['g445', 'g483']);
      expect(sin.candidatos.slice(0, 2).every((c) => c.coincide_factura)).toBe(
        true,
      );
    });

    // 0.0.155 · lo que estaba PENDIENTE en prod el 3-dic-2026: el cargo
    // «fact jet set 1735» de $3,000.00 contra seis gastos de $500.00 con
    // «Factura 1735» en la nota, y las facturas de DOS dígitos de un
    // proveedor («palma comision fact 91»).
    it('pendientes reales: «1735» trae los seis gastos de la factura y «91» los de dos dígitos; el día de una fecha escrita no es un folio', async () => {
      const db = mundo7407();
      db.movimiento_bancario.push(
        cargo('m3000', 3000, {
          fecha: '2026-11-11',
          descripcion:
            'SCN TRANSF. INTERBANCARIA SPEI BBVA MEXICO fact jet set 1735 TRANSPORTES JET SET',
        }),
      );
      const g = (
        id: string,
        monto: number,
        notas: string,
        fecha = '2026-11-11',
      ) => saesa(id, monto, 503, { fecha_gasto: fecha, notas });
      db.gasto.push(
        ...[1, 2, 3, 4, 5, 6].map((i) => g(`g1735-${i}`, 500, 'Factura 1735')),
        g('g1736-a', 5220, 'Factura 1736'),
        g('g1736-b', 500, 'Facturar 1736'),
        g('g91-a', 736.5, 'palma comision fact 91', '2026-12-03'),
        g('g91-b', 736.5, 'palma comision fact 91', '2026-12-03'),
        g(
          'g-fecha',
          1399,
          'Comisión, vuelo Pulticub 29 de octubre 2026',
          '2026-11-12',
        ),
      );
      const { svc } = armar(db);
      const r1735 = await svc.gastosCandidatosDeMovimiento('m3000', {
        q: '1735',
      });
      expect(idsDe(r1735)).toEqual([
        'g1735-1',
        'g1735-2',
        'g1735-3',
        'g1735-4',
        'g1735-5',
        'g1735-6',
      ]);
      expect(r1735.candidatos.every((c) => c.coincide_factura)).toBe(true);
      const r1736 = await svc.gastosCandidatosDeMovimiento('m3000', {
        q: '1736',
      });
      expect(idsDe(r1736)).toEqual(['g1736-a', 'g1736-b']);
      for (const q of ['91', 'fact 91', 'palma 91']) {
        const r = await svc.gastosCandidatosDeMovimiento('m3000', { q });
        expect([q, idsDe(r)]).toEqual([q, ['g91-a', 'g91-b']]);
      }
      const r29 = await svc.gastosCandidatosDeMovimiento('m3000', { q: '29' });
      expect(r29.candidatos).toEqual([]);
    });
  });

  it('un patrón con comas/paréntesis no rompe el `or` (patronIlikeSeguro)', async () => {
    const { svc, log } = armar(mundo());
    await svc.gastosCandidatosDeMovimiento('m8404', { q: 'a,b(c)' });
    const or = log.find((q) => q.tabla === 'gasto' && q.texto.includes('or:'));
    expect(or?.texto).toContain('notas.ilike.*a_b_c_*');
  });

  it('cuenta MXN sin búsqueda: también los USD con T.C. implícito 15–25 (cruzado, al final)', async () => {
    const db = mundo();
    db.gasto.push(
      saesa('g-usd', 120, 315, { moneda: 'USD' }),
      saesa('g-usd-lejos', 10, 315, { moneda: 'USD' }),
    );
    const { svc } = armar(db);
    const r = await svc.gastosCandidatosDeMovimiento('m2231', {});
    const ultimo = r.candidatos[r.candidatos.length - 1];
    // Sin TipoCambioService (este spec no lo inyecta): SIN_OFICIAL, al final
    // de los bancarios (invariante 70, nivel 5).
    expect(ultimo).toMatchObject({
      id: 'g-usd',
      cruzado: true,
      tc_implicito: 18.594833,
      tc_cruce: { nivel: 'SIN_OFICIAL', en_banda: true, fuera_de_lugar: false },
    });
    expect(r.tc_oficial).toBeNull();
    expect(r.candidatos.map((c) => c.id)).not.toContain('g-usd-lejos');
    // Desde el 0.0.75 los USD también salen AL BUSCAR (por su monto en
    // dólares; con oficial, también por su equivalente en pesos).
    const conQ = await svc.gastosCandidatosDeMovimiento('m2231', { q: '120' });
    expect(conQ.candidatos.map((c) => c.id)).toContain('g-usd');
  });

  it('limite ⇒ truncado; el pago parcial entra con su faltante', async () => {
    const db = mundo({
      movimiento_bancario: [cargo('m-parcial', 1000), cargo('m-x', 1801.4)],
      gasto: [saesa('g-grande', 2801.4, 315), saesa('g-otro', 50, 319)],
    });
    const { svc } = armar(db);
    await svc.link('m-parcial', 'g-grande', USER);
    const r = await svc.gastosCandidatosDeMovimiento('m-x', { limite: 1 });
    expect(r.truncado).toBe(true);
    expect(r.candidatos).toEqual([
      expect.objectContaining({
        id: 'g-grande',
        monto_vinculado: 1000,
        faltante: 1801.4,
      }),
    ]);
  });

  it('ABONO ⇒ 400 SOLO_CARGOS; inexistente ⇒ 404', async () => {
    const db = mundo();
    db.movimiento_bancario.push(cargo('abono', 10, { tipo: 'ABONO' }));
    const { svc } = armar(db);
    expect(
      (await error(svc.gastosCandidatosDeMovimiento('abono', {}))).code,
    ).toBe('SOLO_CARGOS');
    expect(
      (await error(svc.gastosCandidatosDeMovimiento('nada', {}))).e,
    ).toBeInstanceOf(NotFoundException);
  });
});

describe('SIN la migración 20261002000002 — todo como el 0.0.51', () => {
  const nuevo = (log: Array<{ tabla: string; texto: string }>) =>
    log.filter(
      (q) =>
        q.tabla === TABLA_PARTES ||
        q.tabla === VISTA_CONCILIACION ||
        q.tabla.startsWith('rpc:') ||
        (/gastos_n/.test(q.texto) && q.texto.trim() !== 'select(gastos_n)'),
    );

  it('lote y candidatos ⇒ 503; UN gasto, lista, resumen, reporte y gastos sin banco como hoy', async () => {
    const { svc, db, log } = armar(mundo(), { sinPartes: true });
    for (const p of [
      svc.linkGastos('m8404', ['g315', 'g319', 'g326'], USER),
      svc.gastosCandidatosDeMovimiento('m8404', {}),
    ]) {
      const r = await error(p);
      expect(r.e).toBeInstanceOf(ServiceUnavailableException);
      expect(r.code).toBe('CONCILIACION_PARTES_NO_DISPONIBLE');
    }
    const r = (await svc.link('m2231', 'g321', USER)) as Row;
    expect(mov(db, 'm2231')).toMatchObject({
      gasto_id: 'g321',
      conciliado: true,
    });
    expect(gasto(db, 'g321').conciliado).toBe(true);
    expect(r).not.toHaveProperty('gastos_estado');
    expect(r).toMatchObject({ gasto_conciliado: true, faltante: 0 });

    const lista = await svc.list({ limit: 100, offset: 0 });
    expect(lista.data[0]).not.toHaveProperty('gastos');
    const resumen = await svc.resumen();
    expect(resumen[0]).not.toHaveProperty('diferencia_lotes');
    await svc.reporteXlsx(CTA, '2026-09-01', '2026-09-30', 'todos');
    await svc.gastosSinBanco('2026-09-01', '2026-09-30');
    await svc.link('m2231', null, USER);
    expect(nuevo(log)).toEqual([]);
  });

  it('gasto_ids de UN elemento sigue funcionando por el camino directo', async () => {
    const { svc, db } = armar(mundo(), { sinPartes: true });
    await svc.linkGastos('m2231', ['g321'], USER);
    expect(mov(db, 'm2231').gasto_id).toBe('g321');
  });

  it('conciliación al revés (13-oct-2026): ESPEJO con la parte = |monto|, sin registro, vista ni lote', async () => {
    const { svc, log } = armar(mundo(), { sinPartes: true });
    await svc.link('m2231', 'g321', USER);
    const r = await svc.conciliacionDeGasto('g321');
    expect(r).toMatchObject({
      estado: 'CONCILIADO',
      fuente: 'ESPEJO',
      vista: null,
      alertas: [],
    });
    expect(r.cargos).toHaveLength(1);
    expect(r.cargos[0]).toMatchObject({
      movimiento_id: 'm2231',
      monto: 2231.38,
      lote: null,
      parte: {
        monto_parte: 2231.38,
        moneda: 'MXN',
        cruzada: false,
        registro: null,
      },
    });
    expect(nuevo(log)).toEqual([]);
  });
});

describe('revisión 2-oct-2026: moneda de la cuenta, uuid, cobros y anti-tope', () => {
  it('lote con la moneda de la cuenta ilegible ⇒ 503 CUENTA_SIN_MONEDA (no un LOTE_MONEDA_DISTINTA que culpa al operador)', async () => {
    const db = mundo();
    db.movimiento_bancario.push(
      cargo('m-sin-cuenta', 5602.8, { cuenta_bancaria_id: 'cta-borrada' }),
    );
    const { svc, log } = armar(db);
    const r = await error(
      svc.linkGastos('m-sin-cuenta', ['g315', 'g319'], USER),
    );
    expect(r.e).toBeInstanceOf(ServiceUnavailableException);
    expect(r.code).toBe('CUENTA_SIN_MONEDA');
    expect(r.message).toBe(MENSAJE_SIN_MONEDA_CUENTA);
    expect(log.some((q) => q.tabla.startsWith('rpc:'))).toBe(false);
    // El endpoint de candidatos responde lo MISMO.
    const c = await error(svc.gastosCandidatosDeMovimiento('m-sin-cuenta', {}));
    expect(c.code).toBe('CUENTA_SIN_MONEDA');
  });

  it('uuid en MAYÚSCULAS en gasto_ids / gasto_id: se encuentra el gasto (antes «ya no existe»)', async () => {
    const U = (n: number) => `aaaaaaaa-0000-4000-8000-000000000${n}`;
    const db = mundo({
      gasto: [
        saesa(U(315), 2801.4, 315),
        saesa(U(319), 2801.4, 319),
        saesa(U(326), 2801.4, 326),
        saesa(U(321), 2231.38, 321),
      ],
    });
    const { svc } = armar(db);
    await svc.linkGastos(
      'm8404',
      [U(315), U(319), U(326)].map((x) => x.toUpperCase()),
      USER,
    );
    expect(partesDe(db, 'm8404').map((p) => p.gasto_id)).toEqual([
      U(315),
      U(319),
      U(326),
    ]);
    await svc.link('m2231', U(321).toUpperCase(), USER);
    expect(mov(db, 'm2231').gasto_id).toBe(U(321));
    // Repetidos que solo difieren en mayúsculas: LOTE_INVALIDO.
    const r = await error(
      svc.linkGastos('m4462', [U(315), U(315).toUpperCase()], USER),
    );
    expect(r.code).toBe('LOTE_INVALIDO');
  });

  it('linkCobro sobre un cargo que ya paga gastos ⇒ 409 MOVIMIENTO_YA_LIGADO (su dinero no se cuenta dos veces)', async () => {
    const { svc, db } = armar(mundo());
    await svc.linkGastos('m8404', ['g315', 'g319', 'g326'], USER);
    const r = await error(svc.linkCobro('m8404', { cobro_id: 'c-1' }, USER));
    expect(r.e).toBeInstanceOf(ConflictException);
    expect(r.code).toBe('MOVIMIENTO_YA_LIGADO');
    expect(r.message).toBe(mensajeMovimientoConGastos(3));
    expect(r.details).toMatchObject({ liga: 'GASTO', gastos_n: 3 });
    expect(mov(db, 'm8404').cobro_id).toBeNull();
    // Con UNA parte (espejo gasto_id) también.
    await svc.link('m2231', 'g321', USER);
    const uno = await error(
      svc.linkCobro('m2231', { cobro_grupo_id: 'sobre-1' }, USER),
    );
    expect(uno.code).toBe('MOVIMIENTO_YA_LIGADO');
    expect(uno.message).toBe(mensajeMovimientoConGastos(1));
    // Desvincular el cobro (ambos null) sigue pasando y no le quita los gastos.
    await svc.linkCobro('m8404', {}, USER);
    expect(mov(db, 'm8404')).toMatchObject({ conciliado: true, gastos_n: 3 });
  });

  it('la lista lee TODAS las partes aunque pasen de 1000 (PostgREST corta en max-rows sin avisar)', async () => {
    const cargos: Row[] = [];
    const gastos: Row[] = [];
    const partes: Row[] = [];
    for (let i = 0; i < 30; i += 1) {
      cargos.push(cargo(`mc${i}`, 400, { conciliado: true }));
      for (let j = 0; j < 40; j += 1) {
        const gid = `gc${i}-${j}`;
        gastos.push(saesa(gid, 10, 315, { conciliado: true }));
        partes.push({
          movimiento_id: `mc${i}`,
          gasto_id: gid,
          monto_parte: 10,
          moneda: 'MXN',
          created_at: '2026-10-02T00:00:00Z',
          created_by: USER,
        });
      }
    }
    const db = mundo({ movimiento_bancario: cargos, gasto: gastos });
    db[TABLA_PARTES] = partes;
    const { svc } = armar(db, { maxFilas: 1000 });
    const lista = await svc.list({ limit: 100, offset: 0 });
    expect(lista.data).toHaveLength(30);
    for (const fila of lista.data) {
      expect(fila.gastos_n).toBe(40);
      expect(fila.gastos as Row[]).toHaveLength(40);
      expect(fila).toMatchObject({ gastos_suma: 400, gastos_diferencia: 0 });
    }
  });
});

// =====================================================================
describe('NÚMERO DE FACTURA del gasto en conciliación (5-oct-2026, API 0.0.57)', () => {
  /**
   * Pedido del cliente: «al momento de la conciliación me apoyan a poner el
   * número de la factura con la que se enlaza el movimiento. Aquí en notas
   * estaría perfecto». Mundo SAESA + las tres fuentes del folio: factura
   * recibida con Serie/Folio, `folio_ticket` (ASUR «FEACZM 72128») y la
   * lectura IA (`valor_ia_extraido.folio`).
   */
  const conFolios = (opts: OpcionesFake = {}) => {
    const db = mundo({
      factura_recibida: [
        { id: 'fr-a', serie: 'A', folio: '0411', uuid_fiscal: 'uuid-a' },
        { id: 'fr-solo-uuid', serie: null, folio: null, uuid_fiscal: 'uuid-z' },
      ],
    });
    Object.assign(gasto(db, 'g315'), { factura_recibida_id: 'fr-a' });
    Object.assign(gasto(db, 'g326'), { factura_recibida_id: 'fr-a' });
    Object.assign(gasto(db, 'g319'), {
      valor_ia_extraido: { folio: 'AB1144717', total: 2801.4 },
    });
    // ±3 días del cargo (24-sep): candidato de «Sugerir».
    Object.assign(gasto(db, 'g321'), {
      folio_ticket: 'FEACZM 72128',
      fecha_gasto: '2026-09-23',
    });
    Object.assign(gasto(db, 'g322'), { factura_recibida_id: 'fr-solo-uuid' });
    Object.assign(mov(db, 'm2231'), { notas: 'pago SAESA' });
    Object.assign(mov(db, 'm4462'), { notas: 'nota del banco' });
    Object.assign(mov(db, 'm4462b'), { notas: 'nota del banco' });
    return armar(db, opts);
  };
  const ligar = async (w: ReturnType<typeof armar>) => {
    await w.svc.linkGastos('m8404', ['g315', 'g319', 'g326'], USER);
    await w.svc.link('m2231', 'g321', USER);
    return w;
  };
  const filasExcel = (gen: jest.Mock) =>
    ((gen.mock.calls[0] as unknown[])[0] as { filas: unknown[][] }).filas;

  it('Excel «Notas»: 1 ↔ 1 con folio_ticket + nota del banco; lote con factura e IA sin duplicar', async () => {
    const w = await ligar(conFolios());
    await w.svc.reporteXlsx(CTA, '2026-09-01', '2026-09-30', 'todos');
    const filas = filasExcel(w.generateTablaXlsx);
    const de = (id: string) =>
      filas.find(
        (f) =>
          f[4] === Number(mov(w.db, id).monto) &&
          (id === 'm4462b' ? f[6] === 'PENDIENTE' : f[6] === 'Conciliado'),
      )!;
    // 1 ↔ 1: «Factura <folio_ticket> · <nota del banco>».
    expect(de('m2231')[8]).toBe('Factura FEACZM 72128 · pago SAESA');
    // Lote: g315 y g326 con la MISMA factura A-0411, g319 con la IA.
    expect(de('m8404')[8]).toBe('Facturas A-0411 · AB1144717');
    // Sin gasto: la nota del banco tal cual (como el 0.0.56).
    expect(de('m4462b')[8]).toBe('nota del banco');
    // «Conciliado con» no cambia.
    expect(de('m2231')[7]).toBe('Gasto Operaciones · vuelo #321');
  });

  it('Excel «Notas»: cobros, ingresos, clasificaciones y reversos llevan SOLO la nota del banco (como el 0.0.56)', async () => {
    // Revisión 5-oct-2026: ninguna línea SIN gasto puede ganar una
    // «Factura …» (ni siquiera con un gasto con folio en el mismo reporte).
    const w = await ligar(conFolios());
    const conciliado = (id: string, extra: Row): Row => ({
      ...cargo(id, 0),
      conciliado: true,
      ...extra,
    });
    w.db.cobro_vuelo = [
      { id: 'cv-1', metodo_cobro: 'TRANSFERENCIA', vuelo_id: 'v-315' },
      { id: 'cv-2', metodo_cobro: 'EFECTIVO', vuelo_id: 'v-318' },
    ];
    w.db.ingreso = [
      {
        id: 'ing-1',
        folio: 12,
        categoria: 'OTROS',
        descripcion: 'Reembolso aseguradora',
      },
    ];
    w.db.conciliacion_clasificacion.push({
      id: 'cl-reverso',
      nombre: 'Cargo devuelto',
      activo: true,
    });
    w.db.movimiento_bancario.push(
      conciliado('m-cobro', {
        tipo: 'ABONO',
        monto: 15000,
        descripcion: 'SPEI RECIBIDO CLIENTE',
        cobro_id: 'cv-1',
        notas: 'depósito de Juan',
      }),
      conciliado('m-cobro-sin', {
        tipo: 'ABONO',
        monto: 900,
        descripcion: 'DEPOSITO SIN NOTA',
        cobro_id: 'cv-2',
        notas: null,
      }),
      conciliado('m-ingreso', {
        tipo: 'ABONO',
        monto: 500,
        descripcion: 'SPEI RECIBIDO ASEGURADORA',
        ingreso_id: 'ing-1',
        notas: 'reembolso del seguro',
      }),
      conciliado('m-clasif', {
        monto: 35.5,
        descripcion: 'COMISION SPEI',
        clasificacion_id: 'cl-comision',
        notas: 'comisión del mes',
      }),
      conciliado('m-rev-c', {
        monto: 1200,
        fecha: '2026-09-21',
        descripcion: 'ASUR CANCUN',
        clasificacion_id: 'cl-reverso',
        notas: 'cargo indebido',
      }),
      conciliado('m-rev-a', {
        tipo: 'ABONO',
        monto: 1200,
        fecha: '2026-09-23',
        descripcion: 'DEVOLUCION ASUR',
        clasificacion_id: 'cl-reverso',
        reverso_de_id: 'm-rev-c',
        notas: null,
      }),
    );
    await w.svc.reporteXlsx(CTA, '2026-09-01', '2026-09-30', 'todos');
    const filas = filasExcel(w.generateTablaXlsx);
    const de = (descripcion: string) => {
      const f = filas.find((x) => x[1] === descripcion);
      if (!f) throw new Error(`sin fila ${descripcion}`);
      return f;
    };
    // Cada línea se reconoce como lo que es («Conciliado con»)…
    expect(de('SPEI RECIBIDO CLIENTE')[7]).toMatch(/^Cobro · vuelo #315/);
    expect(de('DEPOSITO SIN NOTA')[7]).toMatch(/^Cobro · vuelo #318/);
    expect(de('SPEI RECIBIDO ASEGURADORA')[7]).toMatch(/^Ingreso /);
    expect(de('COMISION SPEI')[7]).toBe('Clasificación: Comisión del banco');
    expect(de('ASUR CANCUN')[7]).toMatch(/^Cargo devuelto · devuelto el /);
    expect(de('DEVOLUCION ASUR')[7]).toMatch(
      /^Cargo devuelto · devuelve el cargo del /,
    );
    // …y su «Notas» es la nota del banco BYTE A BYTE ('' sin nota).
    expect(de('SPEI RECIBIDO CLIENTE')[8]).toBe('depósito de Juan');
    expect(de('DEPOSITO SIN NOTA')[8]).toBe('');
    expect(de('SPEI RECIBIDO ASEGURADORA')[8]).toBe('reembolso del seguro');
    expect(de('COMISION SPEI')[8]).toBe('comisión del mes');
    expect(de('ASUR CANCUN')[8]).toBe('cargo indebido');
    expect(de('DEVOLUCION ASUR')[8]).toBe('');
    // En el MISMO reporte las líneas con gasto sí llevan su factura.
    expect(
      filas.some((f) => f[8] === 'Factura FEACZM 72128 · pago SAESA'),
    ).toBe(true);
  });

  it('Excel: la factura SIN Serie/Folio sale como «CFDI <uuid>»', async () => {
    const w = conFolios();
    await w.svc.link('m2231', 'g322', USER);
    await w.svc.reporteXlsx(CTA, '2026-09-01', '2026-09-30', 'conciliados');
    const filas = filasExcel(w.generateTablaXlsx);
    expect(filas.find((f) => f[4] === 2231.38)![8]).toBe(
      'Factura CFDI uuid-z · pago SAESA',
    );
  });

  it('gastos sin banco: columna «Factura» al FINAL (después de «Parcial»)', async () => {
    const w = conFolios();
    await w.svc.reporteXlsx(undefined, '2026-09-01', '2026-09-30', 'sin_banco');
    const arg = (w.generateTablaXlsx.mock.calls[0] as unknown[])[0] as {
      columnas: Array<{ label: string }>;
      filas: unknown[][];
      resaltes: Array<{ col: number }>;
    };
    expect(arg.columnas.map((c) => c.label).slice(-2)).toEqual([
      'Parcial',
      'Factura',
    ]);
    // El resalte naranja sigue en Monto (col 7).
    expect(arg.resaltes.every((r) => r.col === 7)).toBe(true);
    const ultima = (folio: number) =>
      arg.filas.find((f) => f[5] === `#${folio}`)!.at(-1);
    expect(ultima(315)).toBe('A-0411');
    expect(ultima(319)).toBe('AB1144717');
    expect(ultima(321)).toBe('FEACZM 72128');
    expect(ultima(322)).toBe('CFDI uuid-z');
    expect(ultima(318)).toBe('');
  });

  it('lista de movimientos: gasto.folio_comprobante y gastos[].folio_comprobante, sin campos crudos', async () => {
    const w = await ligar(conFolios());
    const lista = await w.svc.list({ limit: 100, offset: 0 });
    const uno = lista.data.find((m) => m.id === 'm2231')!;
    const g = uno.gasto as Row;
    expect(g).toMatchObject({ id: 'g321', folio_comprobante: 'FEACZM 72128' });
    for (const k of ['folio_ticket', 'ia_folio', 'factura']) {
      expect(g).not.toHaveProperty(k);
    }
    expect((uno.gastos as Row[])[0].folio_comprobante).toBe('FEACZM 72128');
    const lote = lista.data.find((m) => m.id === 'm8404')!;
    const gastos = lote.gastos as Row[];
    expect(gastos.map((x) => [x.id, x.folio_comprobante])).toEqual([
      ['g315', 'A-0411'],
      ['g319', 'AB1144717'],
      ['g326', 'A-0411'],
    ]);
    for (const k of ['folio_ticket', 'ia_folio', 'factura']) {
      expect(gastos[0]).not.toHaveProperty(k);
    }
  });

  it('candidatos de «Vincular gasto» y de «Sugerir» traen folio_comprobante', async () => {
    const w = conFolios();
    const r = await w.svc.gastosCandidatosDeMovimiento('m8404', {
      q: '2801.40',
    });
    const porId = new Map(r.candidatos.map((c) => [c.id, c.folio_comprobante]));
    expect(porId.get('g315')).toBe('A-0411');
    expect(porId.get('g319')).toBe('AB1144717');
    // Sin ningún número: null (el campo siempre viaja).
    expect(porId.has('g236')).toBe(true);
    expect(porId.get('g236')).toBeNull();
    // «Sugerir» (±3 días y ±5 % del cargo de 2,231.38 del 24-sep): un
    // candidato con la factura ligada y otro solo con la lectura IA. El
    // folio de los dos sale del EMBED de `gastoRicoCols()` (no de una
    // columna plana): si el select regresara a `GASTO_RICO_COLS` a secas,
    // los dos saldrían null.
    Object.assign(gasto(w.db, 'g318'), {
      fecha_gasto: '2026-09-25',
      factura_recibida_id: 'fr-a',
    });
    Object.assign(gasto(w.db, 'g322'), {
      fecha_gasto: '2026-09-22',
      factura_recibida_id: null,
      valor_ia_extraido: { folio: 'IA-0077', total: 2231.37 },
    });
    const s = await w.svc.sugerir('m2231');
    const folioDe = (id: string) => {
      const c = s.candidatos.find((x) => x.id === id);
      if (!c) throw new Error(`sin candidato ${id}`);
      return c.folio_comprobante;
    };
    expect(folioDe('g321')).toBe('FEACZM 72128');
    expect(folioDe('g318')).toBe('A-0411');
    expect(folioDe('g322')).toBe('IA-0077');
    // Sin los campos crudos del cálculo.
    for (const k of ['ia_folio', 'factura']) {
      expect(s.candidatos[0]).not.toHaveProperty(k);
    }
  });

  it('SIN la migración 20261005000002: ninguna consulta nombra serie (salvo la sonda) y el folio sale de ticket/IA/UUID', async () => {
    const w = await ligar(conFolios({ sinSerieFolio: true }));
    await w.svc.reporteXlsx(CTA, '2026-09-01', '2026-09-30', 'todos');
    const lista = await w.svc.list({ limit: 100, offset: 0 });
    await w.svc.gastosCandidatosDeMovimiento('m8404', {});
    await w.svc.reporteXlsx(undefined, '2026-09-01', '2026-09-30', 'sin_banco');
    const conSerie = w.log.filter(
      (q) =>
        /\bserie\b/.test(q.texto) &&
        !(q.tabla === 'factura_recibida' && q.texto.trim() === 'select(serie)'),
    );
    expect(conSerie).toEqual([]);
    const filas = filasExcel(w.generateTablaXlsx);
    expect(
      filas.find((f) => f[4] === 2231.38 && f[6] === 'Conciliado')![8],
    ).toBe('Factura FEACZM 72128 · pago SAESA');
    expect(
      (lista.data.find((m) => m.id === 'm2231')!.gasto as Row)
        .folio_comprobante,
    ).toBe('FEACZM 72128');
  });
});

// =====================================================================
describe('GET …/gastos-candidatos — excluidos: POR QUÉ no aparece (6-oct-2026, API 0.0.63)', () => {
  // Caso REAL de prod: cargo de $212.00 del 07-sep, «ASUR CANCUN», GASTOS
  // GNRAL (MXN). La oficina buscó «212» y vio «Ningún gasto pendiente
  // coincide…»: los tres gastos de $212.00 (estacionamiento ASUR del 24, 27
  // y 28-sep, vuelos #338 y #330) estaban en EFECTIVO.
  const asur = (
    id: string,
    fecha: string,
    folio: number,
    extra: Row = {},
  ): Row =>
    saesa(id, 212, folio, {
      fecha_gasto: fecha,
      medio_pago: 'EFECTIVO',
      categoria: 'TAXI',
      notas:
        'Aeropuerto de Cancún S.A de C.V. · Cobro estancia (estacionamiento)',
      ...extra,
    });
  const mundo212 = (gastos: Row[] = [], movs: Row[] = []) =>
    mundo({
      vuelo: [
        ...mundo().vuelo,
        { id: 'v-338', folio: 338, aeronave_id: 'av-n41' },
        { id: 'v-330', folio: 330, aeronave_id: 'av-vgv' },
      ],
      gasto: [
        asur('g-24', '2026-09-24', 338),
        asur('g-27', '2026-09-27', 330),
        asur('g-28', '2026-09-28', 330),
        ...gastos,
      ],
      movimiento_bancario: [
        cargo('m212', 212, { fecha: '2026-09-07', descripcion: 'ASUR CANCUN' }),
        ...movs,
      ],
    });
  const ficha = (id: string, fecha: string, folio: number) => ({
    id,
    fecha_gasto: fecha,
    monto: 212,
    moneda: 'MXN',
    medio_pago: 'EFECTIVO',
    categoria: 'TAXI',
    vuelo_id: `v-${folio}`,
    vuelo_folio: folio,
  });
  const consultaExcluidos = (log: Array<{ tabla: string; texto: string }>) =>
    log.filter(
      (q) =>
        q.tabla === 'gasto' &&
        q.texto.includes(`select(${GASTO_EXCLUIDO_COLS})`),
    );

  it('caso real: «212» sin candidatos ⇒ los 3 gastos de $212.00 en EFECTIVO, con fecha y vuelo', async () => {
    const { svc, log } = armar(mundo212());
    const r = await svc.gastosCandidatosDeMovimiento('m212', { q: '212' });
    expect(r.candidatos).toEqual([]);
    expect(r.ventana).toEqual({ desde: '2026-08-08', hasta: '2026-10-07' });
    expect(r.excluidos_monto).toBe(212);
    expect(r.excluidos).toEqual([
      {
        motivo: 'EFECTIVO_U_OTRO_MEDIO',
        n: 3,
        gastos: [
          ficha('g-24', '2026-09-24', 338),
          ficha('g-27', '2026-09-27', 330),
          ficha('g-28', '2026-09-28', 330),
        ],
      },
    ]);
    // UNA consulta extra, sin filtro de medio/conciliado/moneda.
    const extra = consultaExcluidos(log);
    expect(extra).toHaveLength(1);
    expect(extra[0].texto).not.toMatch(/in:medio_pago|eq:conciliado|eq:moneda/);
    // Sin búsqueda la lista también queda vacía: lo mismo.
    const sinQ = await svc.gastosCandidatosDeMovimiento('m212', {});
    expect(sinQ.candidatos).toEqual([]);
    expect(sinQ.excluidos).toEqual(r.excluidos);
  });

  it('mezcla de motivos: efectivo/bodega, ya conciliado (con su cargo), dólares y fuera de ±30 días', async () => {
    const db = mundo212(
      [
        // Bodega de $212.01 (±0.01): otro medio que no toca el banco.
        saesa('g-bodega', 212.01, 315, {
          fecha_gasto: '2026-09-15',
          medio_pago: 'BODEGA',
          categoria: 'REFACCION',
        }),
        // Con tarjeta pero YA cubierto por el cargo del 05-sep.
        saesa('g-conc', 212, 318, {
          fecha_gasto: '2026-09-04',
          medio_pago: 'TARJETA_CORP',
          conciliado: true,
        }),
        // Con tarjeta, en DÓLARES (T.C. implícito 1: no es cruzado).
        saesa('g-usd', 212, 319, {
          fecha_gasto: '2026-09-10',
          medio_pago: 'TARJETA_CORP',
          moneda: 'USD',
        }),
        // Transferencia del 12-jun: fuera de ±30 pero dentro de ±120.
        saesa('g-jun', 212, 321, { fecha_gasto: '2026-06-12' }),
        // Ni del 05-ene (fuera de ±120) ni de otro monto: no se reportan.
        saesa('g-ene', 212, 322, { fecha_gasto: '2026-01-05' }),
        asur('g-213', '2026-09-24', 338, { monto: 213 }),
      ],
      [
        cargo('m-05sep', 212, {
          fecha: '2026-09-05',
          gasto_id: 'g-conc',
          conciliado: true,
        }),
      ],
    );
    const { svc } = armar(db);
    const r = await svc.gastosCandidatosDeMovimiento('m212', { q: '212' });
    expect(r.candidatos).toEqual([]);
    const excluidos = r.excluidos!;
    expect(
      excluidos.map((x) => [x.motivo, x.n, x.gastos.map((y) => y.id)]),
    ).toEqual([
      ['EFECTIVO_U_OTRO_MEDIO', 4, ['g-bodega', 'g-24', 'g-27', 'g-28']],
      ['YA_CONCILIADO', 1, ['g-conc']],
      ['OTRA_MONEDA', 1, ['g-usd']],
      ['FUERA_DE_VENTANA', 1, ['g-jun']],
    ]);
    expect(excluidos[0].gastos[0]).toMatchObject({
      medio_pago: 'BODEGA',
      monto: 212.01,
    });
    expect(excluidos[0].gastos[0]).not.toHaveProperty('conciliado_con');
    expect(excluidos[1].gastos[0].conciliado_con).toEqual([
      {
        movimiento_id: 'm-05sep',
        fecha: '2026-09-05',
        monto: 212,
        moneda: 'MXN',
        cuenta: 'GASTOS GNRAL',
      },
    ]);
    expect(excluidos[2].gastos[0].moneda).toBe('USD');
    expect(excluidos[3].gastos[0]).toMatchObject({
      fecha_gasto: '2026-06-12',
      medio_pago: 'TRANSFERENCIA',
      vuelo_folio: 321,
    });
    // El consejo es cierto: con ±120 días el del 12-jun YA es candidato (y
    // entonces no viaja `excluidos`).
    const amplio = await svc.gastosCandidatosDeMovimiento('m212', {
      q: '212',
      dias: 120,
    });
    expect(amplio.candidatos.map((c) => c.id)).toEqual(['g-jun']);
    expect(amplio).not.toHaveProperty('excluidos');
  });

  it('con candidatos NO viaja (ni se hace la consulta extra): la respuesta del 0.0.62 (+ `tc_oficial`, 0.0.75)', async () => {
    const db = mundo212([
      saesa('g-tdc', 212, 315, {
        fecha_gasto: '2026-09-06',
        medio_pago: 'TARJETA_CORP',
      }),
    ]);
    const { svc, log } = armar(db);
    for (const q of ['212', undefined]) {
      const r = await svc.gastosCandidatosDeMovimiento('m212', { q });
      expect(r.candidatos.map((c) => c.id)).toEqual(['g-tdc']);
      expect(Object.keys(r).sort()).toEqual([
        'candidatos',
        'movimiento',
        'tc_oficial',
        'truncado',
        'ventana',
      ]);
    }
    expect(consultaExcluidos(log)).toEqual([]);
  });

  it('q de TEXTO ⇒ se explica con el monto del CARGO; q numérico ⇒ con el monto de q', async () => {
    const { svc } = armar(mundo212());
    const r = await svc.gastosCandidatosDeMovimiento('m212', { q: 'asur' });
    expect(r.candidatos).toEqual([]);
    expect(r.excluidos_monto).toBe(212);
    expect(r.excluidos!.map((x) => [x.motivo, x.n])).toEqual([
      ['EFECTIVO_U_OTRO_MEDIO', 3],
    ]);

    // Lote: SPEI de 8,404.20 buscado por el monto de cada gasto (2,801.40),
    // capturados en efectivo.
    const lote = mundo({
      gasto: [
        saesa('g315', 2801.4, 315, { medio_pago: 'EFECTIVO' }),
        saesa('g319', 2801.4, 319, { medio_pago: 'EFECTIVO' }),
      ],
      movimiento_bancario: [cargo('m8404', 8404.2)],
    });
    const w = armar(lote);
    const porGasto = await w.svc.gastosCandidatosDeMovimiento('m8404', {
      q: '2801.40',
    });
    expect(porGasto.excluidos_monto).toBe(2801.4);
    expect(
      porGasto.excluidos!.map((x) => [
        x.motivo,
        x.n,
        x.gastos.map((y) => y.id),
      ]),
    ).toEqual([['EFECTIVO_U_OTRO_MEDIO', 2, ['g315', 'g319']]]);
    // Con texto se busca el monto del cargo: nadie de 8,404.20 ⇒ [] (viaja
    // vacío: el API sí buscó).
    const texto = await w.svc.gastosCandidatosDeMovimiento('m8404', {
      q: 'saesa',
    });
    expect(texto.candidatos).toEqual([]);
    expect(texto.excluidos_monto).toBe(8404.2);
    expect(texto.excluidos).toEqual([]);
  });

  it('q ENTERO «212» ⇒ los excluidos se buscan en el MISMO rango [212, 213) que los candidatos', async () => {
    // Revisión 6-oct-2026: con 212.00 ±0.01, un efectivo de $212.40 —que la
    // búsqueda «212» sí abarca— quedaba sin explicar.
    const { svc } = armar(
      mundo212([
        asur('g-212-40', '2026-09-26', 330, { monto: 212.4 }),
        asur('g-213', '2026-09-26', 330, { monto: 213 }),
      ]),
    );
    const r = await svc.gastosCandidatosDeMovimiento('m212', { q: '212' });
    expect(r.candidatos).toEqual([]);
    expect(r.excluidos_monto).toBe(212);
    expect(
      r.excluidos!.map((x) => [x.motivo, x.n, x.gastos.map((y) => y.id)]),
    ).toEqual([
      ['EFECTIVO_U_OTRO_MEDIO', 4, ['g-24', 'g-212-40', 'g-27', 'g-28']],
    ]);
    // Con decimales sigue siendo ±0.01: el de $212.40 ya no entra.
    const exacto = await svc.gastosCandidatosDeMovimiento('m212', {
      q: '212.00',
    });
    expect(exacto.excluidos!.map((x) => [x.motivo, x.n])).toEqual([
      ['EFECTIVO_U_OTRO_MEDIO', 3],
    ]);
  });

  it('best-effort: si la consulta extra falla, la respuesta sale como el 0.0.62; si falla la puente, conciliado_con = null', async () => {
    const caida = armar(mundo212(), {
      fallaConsulta: (tabla, texto) =>
        tabla === 'gasto' && texto.includes(`select(${GASTO_EXCLUIDO_COLS})`),
    });
    const warnCaida = jest
      .spyOn((caida.svc as unknown as { logger: Logger }).logger, 'warn')
      .mockImplementation(() => undefined);
    const r = await caida.svc.gastosCandidatosDeMovimiento('m212', {
      q: '212',
    });
    expect(r.candidatos).toEqual([]);
    expect(r).not.toHaveProperty('excluidos');
    expect(r).not.toHaveProperty('excluidos_monto');
    expect(String(warnCaida.mock.calls[0][0])).toContain(
      'no se pudieron leer los excluidos',
    );

    const conConciliado = () =>
      mundo212(
        [
          saesa('g-conc', 212, 318, {
            fecha_gasto: '2026-09-04',
            medio_pago: 'TARJETA_CORP',
            conciliado: true,
          }),
        ],
        [
          cargo('m-05sep', 212, {
            fecha: '2026-09-05',
            gasto_id: 'g-conc',
            conciliado: true,
          }),
        ],
      );
    const sinPuente = armar(conConciliado(), {
      fallaConsulta: (tabla) => tabla === TABLA_PARTES,
    });
    const warnPuente = jest
      .spyOn((sinPuente.svc as unknown as { logger: Logger }).logger, 'warn')
      .mockImplementation(() => undefined);
    const s = await sinPuente.svc.gastosCandidatosDeMovimiento('m212', {
      q: '212',
    });
    expect(s.excluidos!.map((x) => x.motivo)).toEqual([
      'EFECTIVO_U_OTRO_MEDIO',
      'YA_CONCILIADO',
    ]);
    expect(s.excluidos![1].gastos[0].conciliado_con).toBeNull();
    expect(String(warnPuente.mock.calls[0][0])).toContain(
      'con qué cargo están conciliados',
    );
  });
});

// =====================================================================
describe('GASTO NO BANCARIO con justificación (6-oct-2026, API 0.0.63)', () => {
  // Caso REAL: cargo de $212.00 del 07-sep (ASUR CANCUN, GASTOS GNRAL) que
  // «ningún piloto subió»; el 27 y 28-sep hubo dos estacionamientos de ese
  // monto en EFECTIVO (#330) que Mari facturó. Se liga al del 28 SIN
  // cambiar el medio de pago (la caja de los pilotos no se mueve).
  const RAZON =
    'Nadie capturó el estacionamiento del 7 de septiembre; se usa el ticket facturado del 28 para no perder la deducción.';
  const VINCULO = { justificacion: RAZON, usuarioNombre: 'Mari' };
  const HOY = fechaNota(hoyCancun());
  const NOTA_ASUR =
    'Aeropuerto de Cancún S.A de C.V. · Cobro estancia (estacionamiento)';
  /** Línea del cargo; «gasto <id>» = los 8 primeros caracteres del id del gasto. */
  const lineaCargo = (fecha: string, gastoId: string) =>
    `Vinculado a gasto en EFECTIVO del ${fecha} (Taxi / estacionamiento · vuelo #330 · $212.00 · gasto ${gastoId.slice(0, 8)}): ${RAZON} — Mari, ${HOY}`;
  const lineaGasto = (monto = '$212.00') =>
    `⚠ Conciliado con el cargo bancario del 07-sep-2026 (${monto} · ASUR CANCUN) sin cambiar el medio de pago (EFECTIVO): ${RAZON} — Mari, ${HOY}`;

  const efectivo = (
    id: string,
    fecha: string,
    folio: number,
    extra: Row = {},
  ): Row =>
    saesa(id, 212, folio, {
      fecha_gasto: fecha,
      medio_pago: 'EFECTIVO',
      categoria: 'TAXI',
      notas: NOTA_ASUR,
      verificado_por: 'u-mari',
      verificado_at: '2026-10-01T15:00:00+00:00',
      requiere_visto_bueno: false,
      updated_at: '2026-10-01T15:00:00+00:00',
      ...extra,
    });
  const mundoAsur = (gastos: Row[] = [], movs: Row[] = []) =>
    mundo({
      vuelo: [
        ...mundo().vuelo,
        { id: 'v-338', folio: 338, aeronave_id: 'av-n41' },
        { id: 'v-330', folio: 330, aeronave_id: 'av-vgv' },
      ],
      gasto: [
        efectivo('g-24', '2026-09-24', 338),
        efectivo('g-27', '2026-09-27', 330),
        efectivo('g-28', '2026-09-28', 330),
        ...gastos,
      ],
      movimiento_bancario: [
        cargo('m212', 212, {
          fecha: '2026-09-07',
          descripcion: 'ASUR CANCUN',
          updated_at: '2026-10-02T12:00:00+00:00',
        }),
        ...movs,
      ],
    });
  const updatesDe = (
    log: Array<{ tabla: string; texto: string }>,
    tabla: string,
  ) => log.filter((q) => q.tabla === tabla && q.texto.includes('update('));

  // ------------------------- candidatos -------------------------------

  it('candidatos SIN la bandera: el efectivo no sale y todo candidato dice no_bancario: false', async () => {
    const { svc } = armar(
      mundoAsur([
        saesa('g-tdc', 212, 315, {
          fecha_gasto: '2026-09-06',
          medio_pago: 'TARJETA_CORP',
        }),
      ]),
    );
    const r = await svc.gastosCandidatosDeMovimiento('m212', { q: '212' });
    expect(r.candidatos.map((c) => [c.id, c.no_bancario])).toEqual([
      ['g-tdc', false],
    ]);
  });

  it('«Pago domiciliado» (13-oct-2026, invariante 64): candidato BANCARIO sin la bandera y el PATCH liga SIN justificación ni notas de vínculo', async () => {
    const { svc, db, log } = armar(
      mundoAsur([
        saesa('g-dom', 212, 315, {
          fecha_gasto: '2026-09-06',
          medio_pago: 'DOMICILIADO',
          categoria: 'SERVICIOS',
        }),
      ]),
    );
    const c = await svc.gastosCandidatosDeMovimiento('m212', { q: '212' });
    expect(c.candidatos.map((x) => [x.id, x.no_bancario])).toEqual([
      ['g-dom', false],
    ]);
    const r = (await svc.link('m212', 'g-dom', USER)) as Row;
    expect(partesDe(db, 'm212').map((p) => p.gasto_id)).toEqual(['g-dom']);
    expect(gasto(db, 'g-dom')).toMatchObject({
      conciliado: true,
      medio_pago: 'DOMICILIADO',
    });
    expect(r).not.toHaveProperty('vinculo_no_bancario');
    expect(r.gastos_estado).toEqual([
      expect.objectContaining({ gasto_id: 'g-dom', medio_pago: 'DOMICILIADO' }),
    ]);
    // Como una transferencia: ninguna línea «Vinculado a gasto en …».
    expect(updatesDe(log, 'gasto')).toHaveLength(0);
    expect(updatesDe(log, 'movimiento_bancario')).toHaveLength(0);
  });

  it('con incluir_no_bancarios: bancarios primero, luego efectivo / PERSONAL_* (orden de siempre); BODEGA y conciliados nunca', async () => {
    const { svc, log } = armar(
      mundoAsur([
        // Bancario MÁS LEJOS del cargo que el efectivo: aun así va primero.
        saesa('g-tdc', 212, 315, {
          fecha_gasto: '2026-09-30',
          medio_pago: 'TARJETA_CORP',
        }),
        efectivo('g-pablo', '2026-09-08', 315, {
          medio_pago: 'PERSONAL_PABLO',
        }),
        saesa('g-bodega', 212, 315, {
          fecha_gasto: '2026-09-07',
          medio_pago: 'BODEGA',
          categoria: 'REFACCION',
        }),
        efectivo('g-conc', '2026-09-07', 330, { conciliado: true }),
      ]),
    );
    const r = await svc.gastosCandidatosDeMovimiento('m212', {
      q: '212',
      incluir_no_bancarios: true,
    });
    expect(
      r.candidatos.map((c) => [c.id, c.medio_pago, c.no_bancario]),
    ).toEqual([
      ['g-tdc', 'TARJETA_CORP', false],
      ['g-pablo', 'PERSONAL_PABLO', true],
      ['g-24', 'EFECTIVO', true],
      ['g-27', 'EFECTIVO', true],
      ['g-28', 'EFECTIVO', true],
    ]);
    expect(r).not.toHaveProperty('excluidos');
    // El universo cambió de filtro: todo menos BODEGA (no la lista bancaria).
    // Los cruzados en dólares (invariante 70: en cuenta MXN salen también al
    // buscar) siguen SOLO bancarios aun con la bandera (invariante 48): esa
    // es la ÚNICA lectura con la lista bancaria (sin oficial, solo el rango
    // en dólares de «212»).
    const lecturas = log.filter(
      (q) => q.tabla === 'gasto' && q.texto.includes('eq:conciliado'),
    );
    // Desde el 0.0.119 un ENTERO («212») lee ADEMÁS los folios que terminan
    // así, con el MISMO filtro del universo, y desde el 0.0.154 TAMBIÉN las
    // notas que citan ese número (por eso son 3 con `neq`).
    expect(
      lecturas.filter((q) => q.texto.includes('neq:medio_pago')),
    ).toHaveLength(3);
    expect(
      lecturas.filter(
        (q) =>
          q.texto.includes('neq:medio_pago') &&
          q.texto.includes('or:notas.ilike.*212*'),
      ),
    ).toHaveLength(1);
    expect(
      lecturas.filter(
        (q) =>
          q.texto.includes('neq:medio_pago') &&
          q.texto.includes('or:folio_ticket.ilike.*212'),
      ),
    ).toHaveLength(1);
    expect(
      lecturas.filter((q) => q.texto.includes('in:medio_pago')),
    ).toHaveLength(1);
  });

  it('con la bandera y MÁS bancarios que el límite (caso real: 254 + 223): el efectivo que cuadra entra primero', async () => {
    // Revisión 6-oct-2026: «todos los bancarios y después el efectivo» +
    // corte a 100 dejaba fuera los tres estacionamientos de $212.00.
    const bancarios = Array.from({ length: 120 }, (_, i) =>
      saesa(`g-tdc-${String(i).padStart(3, '0')}`, 300 + i, 315, {
        fecha_gasto: '2026-09-10',
        medio_pago: 'TARJETA_CORP',
      }),
    );
    const { svc } = armar(mundoAsur(bancarios));
    const con = await svc.gastosCandidatosDeMovimiento('m212', {
      incluir_no_bancarios: true,
    });
    expect(con.candidatos).toHaveLength(100);
    expect(con.truncado).toBe(true);
    expect(
      con.candidatos.slice(0, 4).map((c) => [c.id, c.no_bancario]),
    ).toEqual([
      ['g-24', true],
      ['g-27', true],
      ['g-28', true],
      // Luego el resto de los bancarios, en el orden de siempre.
      ['g-tdc-000', false],
    ]);
    // Sin la bandera: lo del 0.0.62 (solo bancarios, ninguno cuadra).
    const sin = await svc.gastosCandidatosDeMovimiento('m212', {});
    expect(sin.candidatos).toHaveLength(100);
    expect(sin.candidatos.some((c) => c.no_bancario)).toBe(false);
    expect(sin.candidatos[0].id).toBe('g-tdc-000');
  });

  it('cruzados (USD contra la cuenta en pesos) SOLO bancarios, también con la bandera', async () => {
    // Un efectivo en dólares ligado 1 ↔ 1 recibiría de la BD el T.C. de ESTE
    // cargo (recalcular_gasto_conciliado), y este cargo no lo pagó.
    const { svc, log } = armar(
      mundoAsur([
        efectivo('g-usd-ef', '2026-09-08', 330, { moneda: 'USD', monto: 11.5 }),
        saesa('g-usd-tdc', 11.2, 315, {
          fecha_gasto: '2026-09-08',
          moneda: 'USD',
          medio_pago: 'TARJETA_CORP',
        }),
      ]),
    );
    const r = await svc.gastosCandidatosDeMovimiento('m212', {
      incluir_no_bancarios: true,
    });
    const ids = r.candidatos.map((c) => c.id);
    expect(ids).toContain('g-usd-tdc');
    expect(ids).not.toContain('g-usd-ef');
    expect(r.candidatos.find((c) => c.id === 'g-usd-tdc')).toMatchObject({
      cruzado: true,
      no_bancario: false,
    });
    // La lectura en USD pide la lista bancaria, no «todo menos BODEGA».
    const usd = log.filter(
      (q) =>
        q.tabla === 'gasto' &&
        q.texto.includes('eq:conciliado') &&
        q.texto.includes('in:medio_pago'),
    );
    expect(usd).toHaveLength(1);
  });

  it('con la bandera y la lista vacía: excluidos ya no cuenta el efectivo como «efectivo u otro medio» (BODEGA sí)', async () => {
    const { svc } = armar(
      mundo({
        vuelo: [
          ...mundo().vuelo,
          { id: 'v-330', folio: 330, aeronave_id: 'av-vgv' },
        ],
        gasto: [
          saesa('g-bodega', 212, 315, {
            fecha_gasto: '2026-09-15',
            medio_pago: 'BODEGA',
            categoria: 'REFACCION',
          }),
          efectivo('g-conc', '2026-09-20', 330, { conciliado: true }),
          efectivo('g-usd', '2026-09-21', 330, { moneda: 'USD' }),
          efectivo('g-jun', '2026-06-12', 330),
        ],
        movimiento_bancario: [
          cargo('m212', 212, { fecha: '2026-09-07', descripcion: 'ASUR' }),
        ],
      }),
    );
    const con = await svc.gastosCandidatosDeMovimiento('m212', {
      q: '212',
      incluir_no_bancarios: true,
    });
    expect(con.candidatos).toEqual([]);
    expect(
      con.excluidos!.map((x) => [x.motivo, x.n, x.gastos.map((y) => y.id)]),
    ).toEqual([
      ['EFECTIVO_U_OTRO_MEDIO', 1, ['g-bodega']],
      ['YA_CONCILIADO', 1, ['g-conc']],
      ['OTRA_MONEDA', 1, ['g-usd']],
      ['FUERA_DE_VENTANA', 1, ['g-jun']],
    ]);
    // Sin la bandera, lo del 0.0.63: los 4 son «efectivo u otro medio».
    const sin = await svc.gastosCandidatosDeMovimiento('m212', { q: '212' });
    expect(sin.excluidos!.map((x) => [x.motivo, x.n])).toEqual([
      ['EFECTIVO_U_OTRO_MEDIO', 4],
    ]);
  });

  // --------------------------- PATCH ----------------------------------

  it('PATCH: un gasto en efectivo SIN justificación ⇒ 400 JUSTIFICACION_REQUERIDA y NADA escrito', async () => {
    const { svc, db, log } = armar(mundoAsur());
    for (const opts of [
      undefined,
      {},
      { justificacion: null },
      { justificacion: '   corta \n ' },
    ]) {
      const r = await error(svc.link('m212', 'g-28', USER, opts));
      expect(r.e).toBeInstanceOf(BadRequestException);
      expect(r.code).toBe('JUSTIFICACION_REQUERIDA');
      expect(r.message).toBe(
        'El gasto del 28 sep está en efectivo: para vincularlo a un cargo del banco escribe por qué (no cambia el medio de pago).',
      );
      expect(r.details).toEqual({
        gastos_no_bancarios: [
          {
            id: 'g-28',
            medio_pago: 'EFECTIVO',
            fecha_gasto: '2026-09-28',
            monto: 212,
          },
        ],
      });
    }
    expect(partesDe(db, 'm212')).toEqual([]);
    expect(log.some((q) => q.tabla.startsWith('rpc:'))).toBe(false);
    expect(log.some((q) => q.texto.includes('update('))).toBe(false);
    expect(gasto(db, 'g-28').notas).toBe(NOTA_ASUR);
  });

  it('PATCH con justificación: liga, NO toca medio / verificado / visto bueno y anota los DOS lados (con CAS)', async () => {
    const { svc, db, log } = armar(mundoAsur());
    const r = (await svc.link('m212', 'g-28', USER, VINCULO)) as Row;
    // La liga de siempre (la «BD» recalcula el gasto).
    expect(partesDe(db, 'm212').map((p) => p.gasto_id)).toEqual(['g-28']);
    expect(mov(db, 'm212')).toMatchObject({
      gasto_id: 'g-28',
      gastos_n: 1,
      conciliado: true,
      notas: lineaCargo('28-sep-2026', 'g-28'),
    });
    expect(gasto(db, 'g-28')).toMatchObject({
      conciliado: true,
      medio_pago: 'EFECTIVO',
      verificado_por: 'u-mari',
      verificado_at: '2026-10-01T15:00:00+00:00',
      requiere_visto_bueno: false,
      notas: `${NOTA_ASUR}\n\n${lineaGasto()}`,
    });
    // Solo `notas` + `updated_by`, con CAS sobre updated_at, en los dos lados.
    for (const tabla of ['gasto', 'movimiento_bancario']) {
      const ups = updatesDe(log, tabla);
      expect(ups).toHaveLength(1);
      expect(ups[0].texto).toContain('update(notas,updated_by)');
      expect(ups[0].texto).toContain('eq:updated_at');
    }
    // Respuesta: la fila ya anotada, el medio y el aditivo.
    expect(r).toMatchObject({
      notas: lineaCargo('28-sep-2026', 'g-28'),
      gasto_conciliado: true,
      vinculo_no_bancario: { gasto_ids: ['g-28'], notas_anotadas: true },
    });
    expect(r.gastos_estado).toEqual([
      expect.objectContaining({ gasto_id: 'g-28', medio_pago: 'EFECTIVO' }),
    ]);
    // Los otros dos de efectivo, intactos.
    expect(gasto(db, 'g-27').notas).toBe(NOTA_ASUR);
    expect(gasto(db, 'g-24')).not.toHaveProperty('updated_by');
  });

  it('desvincular (gasto_id: null) retira las líneas de los dos lados; lo de la oficina se queda', async () => {
    const { svc, db } = armar(mundoAsur());
    await svc.link('m212', 'g-28', USER, VINCULO);
    mov(db, 'm212').notas =
      `${String(mov(db, 'm212').notas)}\nRevisado con Mari`;
    const r = (await svc.link('m212', null, USER)) as Row;
    expect(partesDe(db, 'm212')).toEqual([]);
    expect(mov(db, 'm212').notas).toBe('Revisado con Mari');
    expect(gasto(db, 'g-28')).toMatchObject({
      conciliado: false,
      medio_pago: 'EFECTIVO',
      notas: NOTA_ASUR,
    });
    expect(r).toMatchObject({ gastos_estado: [], notas: 'Revisado con Mari' });
    expect(r).not.toHaveProperty('vinculo_no_bancario');
  });

  it('desvincular TODO limpia el cargo aunque al gasto le cambiaran categoría, vuelo, fecha o monto después de ligarlo', async () => {
    const { svc, db } = armar(mundoAsur());
    await svc.link('m212', 'g-28', USER, VINCULO);
    Object.assign(gasto(db, 'g-28'), {
      categoria: 'OPERACIONES',
      vuelo_id: 'v-338',
      fecha_gasto: '2026-09-29',
      monto: 211.5,
    });
    await svc.link('m212', null, USER);
    expect(mov(db, 'm212').notas).toBeNull();
    expect(gasto(db, 'g-28').notas).toBe(NOTA_ASUR);
  });

  it('desvincular TODO limpia el cargo aunque no se pudieran leer sus gastos antes (todoElCargo)', async () => {
    let fallarUnaVez = false;
    const { svc, db } = armar(mundoAsur(), {
      fallaConsulta: (tabla, texto) => {
        if (!fallarUnaVez) return false;
        if (tabla !== TABLA_PARTES || !texto.includes('in:movimiento_id')) {
          return false;
        }
        fallarUnaVez = false;
        return true;
      },
    });
    await svc.link('m212', 'g-28', USER, VINCULO);
    mov(db, 'm212').notas =
      `Revisado con Mari\n\n${String(mov(db, 'm212').notas)}`;
    const warn = jest
      .spyOn((svc as unknown as { logger: Logger }).logger, 'warn')
      .mockImplementation(() => undefined);
    fallarUnaVez = true;
    await svc.link('m212', null, USER);
    expect(fallarUnaVez).toBe(false);
    expect(partesDe(db, 'm212')).toEqual([]);
    // El cargo pierde TODAS sus líneas sin saber de qué gastos eran.
    expect(mov(db, 'm212').notas).toBe('Revisado con Mari');
    // El gasto no se sabía: conserva su línea (y el warn lo dice).
    expect(gasto(db, 'g-28').notas).toBe(`${NOTA_ASUR}\n\n${lineaGasto()}`);
    expect(
      warn.mock.calls.some((c) =>
        String(c[0]).includes('no se leyeron sus gastos antes de desvincular'),
      ),
    ).toBe(true);
  });

  it('desligar un cargo de gastos bancarios no escribe notas ni lee la cuenta (cero costo para lo de siempre)', async () => {
    const { svc, log } = armar(mundo());
    await svc.linkGastos('m8404', ['g315', 'g319', 'g326'], USER);
    const antes = log.length;
    await svc.link('m8404', null, USER);
    const despues = log.slice(antes);
    expect(despues.some((q) => q.texto.includes('update(notas'))).toBe(false);
    expect(despues.some((q) => q.tabla === 'cuenta_bancaria')).toBe(false);
  });

  it('lote mixto (transferencia + efectivo): sin razón 400 SOLO por el de efectivo; con ella liga los dos y anota SOLO el de efectivo', async () => {
    const { svc, db } = armar(
      mundoAsur(
        [
          saesa('g-tr', 212, 315, {
            fecha_gasto: '2026-09-06',
            medio_pago: 'TRANSFERENCIA',
            notas: 'SPEI ASUR',
          }),
        ],
        [
          cargo('m424', 424, {
            fecha: '2026-09-07',
            descripcion: 'ASUR CANCUN',
          }),
        ],
      ),
    );
    const sinRazon = await error(
      svc.linkGastos('m424', ['g-tr', 'g-28'], USER),
    );
    expect(sinRazon.code).toBe('JUSTIFICACION_REQUERIDA');
    expect(sinRazon.details).toEqual({
      gastos_no_bancarios: [
        {
          id: 'g-28',
          medio_pago: 'EFECTIVO',
          fecha_gasto: '2026-09-28',
          monto: 212,
        },
      ],
    });
    expect(partesDe(db, 'm424')).toEqual([]);

    const r = (await svc.linkGastos(
      'm424',
      ['g-tr', 'g-28'],
      USER,
      VINCULO,
    )) as Row;
    expect(
      partesDe(db, 'm424')
        .map((p) => p.gasto_id)
        .sort(),
    ).toEqual(['g-28', 'g-tr']);
    expect(mov(db, 'm424').notas).toBe(lineaCargo('28-sep-2026', 'g-28'));
    expect(gasto(db, 'g-tr').notas).toBe('SPEI ASUR');
    expect(gasto(db, 'g-28').notas).toBe(
      `${NOTA_ASUR}\n\n${lineaGasto('$424.00')}`,
    );
    expect(r.vinculo_no_bancario).toEqual({
      gasto_ids: ['g-28'],
      notas_anotadas: true,
    });
    expect(
      (r.gastos_estado as Row[]).map((x) => [x.gasto_id, x.medio_pago]).sort(),
    ).toEqual([
      ['g-28', 'EFECTIVO'],
      ['g-tr', 'TRANSFERENCIA'],
    ]);
    // Dos de efectivo en el MISMO cargo: una línea por gasto, renglón seguido.
    const w = armar(
      mundoAsur(
        [],
        [
          cargo('m424', 424, {
            fecha: '2026-09-07',
            descripcion: 'ASUR CANCUN',
          }),
        ],
      ),
    );
    await w.svc.linkGastos('m424', ['g-27', 'g-28'], USER, VINCULO);
    expect(mov(w.db, 'm424').notas).toBe(
      `${lineaCargo('27-sep-2026', 'g-27')}\n${lineaCargo('28-sep-2026', 'g-28')}`,
    );
  });

  it('BODEGA (salida de inventario) ⇒ 409 GASTO_BODEGA aunque traiga justificación; nada escrito', async () => {
    const { svc, db, log } = armar(
      mundoAsur([
        saesa('g-bodega', 212, 315, {
          fecha_gasto: '2026-09-15',
          medio_pago: 'BODEGA',
          categoria: 'REFACCION',
        }),
      ]),
    );
    const r = await error(svc.link('m212', 'g-bodega', USER, VINCULO));
    expect(r.e).toBeInstanceOf(ConflictException);
    expect(r.code).toBe('GASTO_BODEGA');
    expect(r.message).toBe(
      'El gasto del 15 sep es una salida de inventario (Bodega): no se pagó con el banco y no se puede vincular a un cargo.',
    );
    expect(r.details).toEqual({
      gastos_bodega: [
        { id: 'g-bodega', fecha_gasto: '2026-09-15', monto: 212 },
      ],
    });
    expect(partesDe(db, 'm212')).toEqual([]);
    expect(log.some((q) => q.tabla.startsWith('rpc:'))).toBe(false);
  });

  it('efectivo en DÓLARES contra un cargo en pesos ⇒ 409 NO_BANCARIO_OTRA_MONEDA aunque traiga razón; nada escrito ni T.C. derivado', async () => {
    for (const sinPartes of [false, true]) {
      const { svc, db, log } = armar(
        mundoAsur([
          efectivo('g-usd-ef', '2026-09-21', 330, {
            moneda: 'USD',
            monto: 11.5,
          }),
        ]),
        { sinPartes },
      );
      const r = await error(svc.link('m212', 'g-usd-ef', USER, VINCULO));
      expect(r.e).toBeInstanceOf(ConflictException);
      expect(r.code).toBe('NO_BANCARIO_OTRA_MONEDA');
      expect(r.message).toBe(
        'El gasto del 21 sep está en USD y no se pagó con el banco: solo se puede vincular a un cargo de su misma moneda (este cargo es de una cuenta en MXN), para no cambiarle el tipo de cambio.',
      );
      expect(r.details).toEqual({
        moneda_cuenta: 'MXN',
        gastos_otra_moneda: [
          {
            id: 'g-usd-ef',
            moneda: 'USD',
            fecha_gasto: '2026-09-21',
            monto: 11.5,
          },
        ],
      });
      expect(mov(db, 'm212')).toMatchObject({ gasto_id: null, notas: null });
      expect(gasto(db, 'g-usd-ef')).toMatchObject({
        conciliado: false,
        tc_gasto: null,
      });
      expect(log.some((q) => q.tabla.startsWith('rpc:'))).toBe(false);
      expect(log.some((q) => q.texto.includes('update('))).toBe(false);
    }
  });

  it('cuenta ilegible con un gasto en efectivo ⇒ 503 CUENTA_SIN_MONEDA (no se liga a ciegas)', async () => {
    const { svc, db } = armar(mundoAsur(), {
      fallaLectura: ['cuenta_bancaria'],
    });
    const r = await error(svc.link('m212', 'g-28', USER, VINCULO));
    expect(r.e).toBeInstanceOf(ServiceUnavailableException);
    expect(r.code).toBe('CUENTA_SIN_MONEDA');
    expect(partesDe(db, 'm212')).toEqual([]);
  });

  it('idempotencia: re-ligar el mismo gasto no pide razón ni duplica; ligar → desligar → ligar deja UNA línea por lado', async () => {
    const { svc, db } = armar(mundoAsur());
    await svc.link('m212', 'g-28', USER, VINCULO);
    const notasMov = mov(db, 'm212').notas;
    const notasGasto = gasto(db, 'g-28').notas;
    // Panel que reintenta: la re-liga idéntica es no-op, sin razón.
    const r = (await svc.link('m212', 'g-28', USER)) as Row;
    expect(r).not.toHaveProperty('vinculo_no_bancario');
    await svc.link('m212', 'g-28', USER, VINCULO);
    expect(mov(db, 'm212').notas).toBe(notasMov);
    expect(gasto(db, 'g-28').notas).toBe(notasGasto);
    await svc.link('m212', null, USER);
    await svc.link('m212', 'g-28', USER, VINCULO);
    expect(mov(db, 'm212').notas).toBe(lineaCargo('28-sep-2026', 'g-28'));
    expect(gasto(db, 'g-28').notas).toBe(`${NOTA_ASUR}\n\n${lineaGasto()}`);
  });

  it('cambiar el gasto del cargo (28 → 27): el que se suelta pierde su línea en los dos lados', async () => {
    const { svc, db } = armar(mundoAsur());
    await svc.link('m212', 'g-28', USER, VINCULO);
    await svc.link('m212', 'g-27', USER, VINCULO);
    expect(partesDe(db, 'm212').map((p) => p.gasto_id)).toEqual(['g-27']);
    expect(mov(db, 'm212').notas).toBe(lineaCargo('27-sep-2026', 'g-27'));
    expect(gasto(db, 'g-28')).toMatchObject({
      conciliado: false,
      notas: NOTA_ASUR,
    });
    expect(gasto(db, 'g-27').notas).toBe(`${NOTA_ASUR}\n\n${lineaGasto()}`);
  });

  it('reemplazo 28 → 27 con el 28 ya editado (categoría y vuelo): su línea igual sale del cargo (se reconoce por su id)', async () => {
    const { svc, db } = armar(mundoAsur());
    await svc.link('m212', 'g-28', USER, VINCULO);
    Object.assign(gasto(db, 'g-28'), {
      categoria: 'OPERACIONES',
      vuelo_id: 'v-338',
    });
    await svc.link('m212', 'g-27', USER, VINCULO);
    expect(mov(db, 'm212').notas).toBe(lineaCargo('27-sep-2026', 'g-27'));
    expect(gasto(db, 'g-28').notas).toBe(NOTA_ASUR);
  });

  it('dos estacionamientos IGUALES del mismo día en un lote: una línea por gasto; soltar uno deja la del otro', async () => {
    const gemelo = efectivo('g-28b', '2026-09-28', 330);
    const { svc, db } = armar(
      mundoAsur(
        [gemelo],
        [
          cargo('m424', 424, {
            fecha: '2026-09-07',
            descripcion: 'ASUR CANCUN',
          }),
        ],
      ),
    );
    await svc.linkGastos('m424', ['g-28', 'g-28b'], USER, VINCULO);
    expect(mov(db, 'm424').notas).toBe(
      `${lineaCargo('28-sep-2026', 'g-28')}\n${lineaCargo('28-sep-2026', 'g-28b')}`,
    );
    // Reemplazo [28, 28b] → [28b, 27]: sale SOLO la línea del 28.
    await svc.linkGastos('m424', ['g-28b', 'g-27'], USER, VINCULO);
    expect(mov(db, 'm424').notas).toBe(
      `${lineaCargo('28-sep-2026', 'g-28b')}\n${lineaCargo('27-sep-2026', 'g-27')}`,
    );
    expect(gasto(db, 'g-28').notas).toBe(NOTA_ASUR);
  });

  it('CAS: si alguien escribe las notas entre la lectura y el update, se relee y se reintenta sin perder lo suyo', async () => {
    let primera = true;
    const { svc, db, log } = armar(mundoAsur(), {
      antesDeUpdate: (tabla, patch, base) => {
        if (tabla !== 'gasto' || !('notas' in patch) || !primera) return;
        primera = false;
        const g = base.gasto.find((x) => x.id === 'g-28')!;
        g.notas = `${NOTA_ASUR}\nLo editó Itzi al mismo tiempo`;
        g.updated_at = '2026-10-06T20:00:00+00:00';
      },
    });
    const r = (await svc.link('m212', 'g-28', USER, VINCULO)) as Row;
    expect(gasto(db, 'g-28').notas).toBe(
      `${NOTA_ASUR}\nLo editó Itzi al mismo tiempo\n\n${lineaGasto()}`,
    );
    expect(updatesDe(log, 'gasto')).toHaveLength(2);
    expect(r.vinculo_no_bancario).toEqual({
      gasto_ids: ['g-28'],
      notas_anotadas: true,
    });
  });

  it('si la anotación falla DESPUÉS de ligar, la liga se queda (notas_anotadas: false) y hay warn', async () => {
    const { svc, db } = armar(mundoAsur(), {
      falloUpdate: { tabla: 'gasto', error: { message: 'caída' } },
    });
    const warn = jest
      .spyOn((svc as unknown as { logger: Logger }).logger, 'warn')
      .mockImplementation(() => undefined);
    const r = (await svc.link('m212', 'g-28', USER, VINCULO)) as Row;
    expect(partesDe(db, 'm212').map((p) => p.gasto_id)).toEqual(['g-28']);
    expect(gasto(db, 'g-28')).toMatchObject({
      conciliado: true,
      medio_pago: 'EFECTIVO',
      notas: NOTA_ASUR,
    });
    expect(r.vinculo_no_bancario).toEqual({
      gasto_ids: ['g-28'],
      notas_anotadas: false,
    });
    expect(String(warn.mock.calls.at(-1)?.[0])).toContain('la liga quedó');
  });

  it('lista: `gasto.medio_pago` (una parte) y `gastos[].medio_pago` (lote) para marcar «Efectivo»', async () => {
    const { svc, log } = armar(
      mundoAsur(
        [
          saesa('g-tr', 212, 315, {
            fecha_gasto: '2026-09-06',
            medio_pago: 'TRANSFERENCIA',
          }),
        ],
        [
          cargo('m424', 424, {
            fecha: '2026-09-07',
            descripcion: 'ASUR CANCUN',
          }),
        ],
      ),
    );
    await svc.link('m212', 'g-28', USER, VINCULO);
    await svc.linkGastos('m424', ['g-tr', 'g-27'], USER, VINCULO);
    const lista = await svc.list({ limit: 100, offset: 0 });
    const uno = lista.data.find((m) => m.id === 'm212')!;
    expect((uno.gasto as Row).medio_pago).toBe('EFECTIVO');
    const lote = lista.data.find((m) => m.id === 'm424')!;
    expect((lote.gastos as Row[]).map((g) => [g.id, g.medio_pago])).toEqual([
      ['g-tr', 'TRANSFERENCIA'],
      ['g-27', 'EFECTIVO'],
    ]);
    // Y es porque se PIDE (el PostgREST de prueba embebe la fila entera).
    expect(
      log.some((q) =>
        q.texto.includes(
          'gasto:gasto!gasto_id(id, monto, moneda, categoria, fecha_gasto, vuelo_id, compra_id, medio_pago,',
        ),
      ),
    ).toBe(true);
    expect(
      log.some(
        (q) =>
          q.tabla === 'gasto' &&
          q.texto.includes(
            'select(id, monto, moneda, categoria, fecha_gasto, vuelo_id, lugar, notas, medio_pago,',
          ),
      ),
    ).toBe(true);
  });

  it('SIN la migración de partes (camino directo): la MISMA regla y las mismas notas', async () => {
    const { svc, db } = armar(mundoAsur(), { sinPartes: true });
    const r0 = await error(svc.link('m212', 'g-28', USER));
    expect(r0.code).toBe('JUSTIFICACION_REQUERIDA');
    expect(mov(db, 'm212').gasto_id).toBeNull();
    const r = (await svc.link('m212', 'g-28', USER, VINCULO)) as Row;
    expect(mov(db, 'm212')).toMatchObject({
      gasto_id: 'g-28',
      conciliado: true,
      notas: lineaCargo('28-sep-2026', 'g-28'),
    });
    expect(gasto(db, 'g-28')).toMatchObject({
      conciliado: true,
      medio_pago: 'EFECTIVO',
      notas: `${NOTA_ASUR}\n\n${lineaGasto()}`,
    });
    expect(r).toMatchObject({
      notas: lineaCargo('28-sep-2026', 'g-28'),
      vinculo_no_bancario: { gasto_ids: ['g-28'], notas_anotadas: true },
    });
    await svc.link('m212', null, USER);
    expect(mov(db, 'm212').notas).toBeNull();
    expect(gasto(db, 'g-28').notas).toBe(NOTA_ASUR);
  });
});

// =====================================================================
describe('CONCILIACIÓN AL REVÉS — conciliacionDeGasto / leerCargosDeGastos (13-oct-2026)', () => {
  // Pedido de la oficina: en Gastos, el badge «Conciliado» no decía CON QUÉ
  // cargo. Mundo SAESA + Mary Cruz (USER), cuentas activas, una PASARELA y
  // el archivo «scotia gastos (6).pdf» que importó Jimmy Chi (con un
  // storage_path que JAMÁS debe salir).
  const ARCHIVO = {
    id: 'ec-gastos-6',
    cuenta_bancaria_id: CTA,
    filename: 'scotia gastos (6).pdf',
    formato: 'pdf',
    movimientos_importados: 87,
    created_at: '2026-09-29T16:00:00+00:00',
    created_by: 'u-jimmy',
    storage_path: 'estados-cuenta/2026/09/scotia-gastos-6.pdf',
  };
  const CTA_PAYWISE = 'cta-paywise';
  const conArchivo = (m: Row): Row => ({
    estado_cuenta_id: ARCHIVO.id,
    created_by: 'u-jimmy',
    ...m,
  });
  const mundoRev = (extra: Partial<Tablas> = {}): Tablas => {
    const base = mundo();
    return {
      ...base,
      usuario: [
        { id: 'u-jimmy', nombre: 'Jimmy Chi' },
        { id: USER, nombre: 'Mary Cruz' },
      ],
      cuenta_bancaria: [
        ...base.cuenta_bancaria.map((c) => ({
          ...c,
          activa: true,
          // Lo que nunca debe viajar.
          numero_cuenta: '0123456789',
          clabe: '044180001234567890',
        })),
        {
          id: CTA_PAYWISE,
          alias: 'Paywise',
          banco: 'Paywise',
          moneda: 'MXN',
          tipo: 'PASARELA',
          activa: true,
        },
        {
          id: 'cta-vieja',
          alias: 'AAA CERRADA',
          banco: 'Banamex',
          moneda: 'MXN',
          tipo: 'BANCO',
          activa: false,
        },
      ],
      estado_cuenta_archivo: [ARCHIVO],
      movimiento_bancario: base.movimiento_bancario.map(conArchivo),
      ...extra,
    };
  };
  const despues = (
    log: Array<{ tabla: string; texto: string }>,
    desde: number,
  ) => log.slice(desde);

  it('(a) 1↔1: un cargo con su parte, sin lote, CONCILIADO y quién registró la liga', async () => {
    const { svc } = armar(mundoRev());
    await svc.link('m2231', 'g321', USER);
    const r = await svc.conciliacionDeGasto('g321');
    expect(r).toMatchObject({
      estado: 'CONCILIADO',
      fuente: 'PUENTE',
      alertas: [],
      ultimos_movimientos: null,
      vista: {
        n_partes: 1,
        cruzado: false,
        suma: 2231.38,
        monto_vinculado: 2231.38,
        faltante: 0,
        cubierto: true,
      },
    });
    expect(r.gasto).toEqual({
      id: 'g321',
      fecha_gasto: '2026-09-20',
      categoria: 'OPERACIONES',
      monto: 2231.38,
      moneda: 'MXN',
      medio_pago: 'TRANSFERENCIA',
      tarjeta_terminacion: null,
      tc_gasto: null,
      conciliado: true,
      vuelo_id: 'v-321',
      vuelo_folio: 321,
      proveedor: null,
      lugar: null,
      notas_primera_linea: 'Pago VIP SAESA',
      folio_comprobante: null,
      // ADITIVOS (20-oct-2026, invariante 98): sin cuenta capturada.
      cuenta_bancaria_id: null,
      cuenta_alias: null,
    });
    expect(r.cargos).toHaveLength(1);
    expect(r.cargos[0]).toMatchObject({
      movimiento_id: 'm2231',
      fecha: '2026-09-24',
      monto: 2231.38,
      moneda: 'MXN',
      lote: null,
      cuenta: {
        id: CTA,
        alias: 'GASTOS GNRAL',
        banco: 'Scotiabank',
        moneda: 'MXN',
        tipo: 'BANCO',
      },
      parte: { monto_parte: 2231.38, moneda: 'MXN', cruzada: false },
      sin_archivo: null,
      justificacion: null,
      notas_oficina: null,
    });
    expect(r.cargos[0].parte.registro?.por).toBe('Mary Cruz');
  });

  it('(b) parte del BACKFILL (created_at 2026-10-02T00:00:00Z) ⇒ sin registro', async () => {
    const db = mundoRev();
    mov(db, 'm2231').gasto_id = 'g321';
    mov(db, 'm2231').conciliado = true;
    gasto(db, 'g321').conciliado = true;
    const { svc } = armar(db);
    const r = await svc.conciliacionDeGasto('g321');
    expect(r.cargos).toHaveLength(1);
    expect(r.cargos[0].parte.registro).toBeNull();
  });

  it('(c) lote visto desde #319: gastos[] de anotarPartes, suma y diferencia TAL CUAL; el centavo no toca el gasto', async () => {
    const { svc, db } = armar(mundoRev());
    await svc.linkGastos('m8404', ['g315', 'g319', 'g326'], USER);
    await svc.linkGastos('m4462', ['g318', 'g322'], USER);
    const r = await svc.conciliacionDeGasto('g319');
    expect(r.estado).toBe('CONCILIADO');
    const lote = r.cargos[0].lote!;
    expect(lote).toMatchObject({
      gastos_n: 3,
      gastos_suma: 8404.2,
      gastos_diferencia: 0,
    });
    expect((lote.gastos ?? []).map((g) => g.id)).toEqual([
      'g315',
      'g319',
      'g326',
    ]);
    expect(lote.gastos![1]).toMatchObject({
      monto_parte: 2801.4,
      notas_primera_linea: 'Pago VIP SAESA',
    });
    expect(r.cargos[0].parte.monto_parte).toBe(2801.4);
    const centavo = await svc.conciliacionDeGasto('g318');
    expect(centavo.cargos[0].lote).toMatchObject({
      gastos_n: 2,
      gastos_suma: 4462.74,
      gastos_diferencia: 0.01,
    });
    expect(centavo.gasto.monto).toBe(2231.37);
    expect(gasto(db, 'g318').monto).toBe(2231.37);
  });

  it('(d) dos cargos que cubren el gasto (fecha e id); con uno solo ⇒ PARCIAL con el faltante de la vista', async () => {
    const db = mundoRev({
      gasto: [
        ...mundo().gasto,
        saesa('g-2000', 2000, 315, { fecha_gasto: '2026-09-23' }),
      ],
      movimiento_bancario: [
        ...mundo().movimiento_bancario.map(conArchivo),
        conArchivo(cargo('m-1200', 1200, { fecha: '2026-09-25' })),
        conArchivo(cargo('m-0800', 800, { fecha: '2026-09-24' })),
      ],
    });
    const { svc } = armar(db);
    await svc.link('m-1200', 'g-2000', USER);
    const parcial = await svc.conciliacionDeGasto('g-2000');
    expect(parcial.estado).toBe('PARCIAL');
    expect(parcial.vista).toMatchObject({ suma: 1200, faltante: 800 });
    expect(parcial.ultimos_movimientos).not.toBeNull();
    await svc.link('m-0800', 'g-2000', USER);
    const r = await svc.conciliacionDeGasto('g-2000');
    expect(r.estado).toBe('CONCILIADO');
    expect(r.cargos.map((c) => [c.movimiento_id, c.parte.monto_parte])).toEqual(
      [
        ['m-0800', 800],
        ['m-1200', 1200],
      ],
    );
    expect(r.vista).toMatchObject({ n_partes: 2, suma: 2000, faltante: 0 });
    expect(r.ultimos_movimientos).toBeNull();
  });

  it('(e) USD contra la cuenta en pesos: cruzada, el T.C. GUARDADO, suma 0; sin T.C. ⇒ TC_NO_REGISTRADO', async () => {
    const usd = (tc: number | null) =>
      mundoRev({
        gasto: [
          saesa('g-usd', 722.9, 315, {
            moneda: 'USD',
            categoria: 'REFACCION',
            medio_pago: 'TARJETA_CORP',
            conciliado: true,
            tc_gasto: tc,
          }),
        ],
        movimiento_bancario: [
          conArchivo(
            cargo('m-asp', 12451.49, {
              fecha: '2026-08-07',
              descripcion: 'AIRCRAFT SPRUCE AND SP',
              gasto_id: 'g-usd',
              conciliado: true,
            }),
          ),
        ],
      });
    const { svc } = armar(usd(17.2244));
    const r = await svc.conciliacionDeGasto('g-usd');
    expect(r.cargos[0].parte).toMatchObject({
      monto_parte: 12451.49,
      moneda: 'MXN',
      cruzada: true,
    });
    // El guardado, NO 12451.49 / 722.90 = 17.22436…
    expect(r.gasto.tc_gasto).toBe(17.2244);
    expect(r.vista).toMatchObject({
      cruzado: true,
      suma: 0,
      monto_vinculado: 722.9,
      faltante: 0,
    });
    expect(r.alertas).toEqual([]);
    const sinTc = await armar(usd(null)).svc.conciliacionDeGasto('g-usd');
    expect(sinTc.gasto.tc_gasto).toBeNull();
    expect(sinTc.alertas).toEqual(['TC_NO_REGISTRADO']);
  });

  it('(f) efectivo ligado CON justificación: la razón y quién; notas de la oficina sin la línea; medio intacto', async () => {
    const RAZON =
      'Nadie capturó el estacionamiento del 7 de septiembre; se usa el ticket facturado del 28.';
    const db = mundoRev({
      vuelo: [
        ...mundo().vuelo,
        { id: 'v-330', folio: 330, aeronave_id: 'av-vgv' },
      ],
      gasto: [
        saesa('g-28', 212, 330, {
          fecha_gasto: '2026-09-28',
          medio_pago: 'EFECTIVO',
          categoria: 'TAXI',
          notas: 'Cobro estancia (estacionamiento)',
          updated_at: '2026-10-01T15:00:00+00:00',
        }),
      ],
      movimiento_bancario: [
        conArchivo(
          cargo('m212', 212, {
            fecha: '2026-09-07',
            descripcion: 'ASUR CANCUN',
            notas: 'Revisar con Jimmy',
            updated_at: '2026-10-02T12:00:00+00:00',
          }),
        ),
      ],
    });
    const { svc } = armar(db);
    await svc.link('m212', 'g-28', USER, {
      justificacion: RAZON,
      usuarioNombre: 'Mary Cruz',
    });
    const r = await svc.conciliacionDeGasto('g-28');
    expect(r.estado).toBe('CONCILIADO');
    expect(r.gasto.medio_pago).toBe('EFECTIVO');
    expect(r.cargos[0].justificacion).toMatchObject({
      medio: 'EFECTIVO',
      razon: RAZON,
      firmante: 'Mary Cruz',
      fecha: fechaNota(hoyCancun()),
    });
    expect(r.cargos[0].notas_oficina).toBe('Revisar con Jimmy');
  });

  it('(g) cuenta PASARELA ⇒ cuenta.tipo PASARELA', async () => {
    const db = mundoRev({
      gasto: [
        saesa('g-pw', 7500, 315, { medio_pago: 'PAYWISE', conciliado: true }),
      ],
      movimiento_bancario: [
        conArchivo(
          cargo('m-pw', 7500, {
            cuenta_bancaria_id: CTA_PAYWISE,
            fecha: '2026-09-30',
            descripcion: 'itzy 2da sep',
            gasto_id: 'g-pw',
            conciliado: true,
          }),
        ),
      ],
    });
    const r = await armar(db).svc.conciliacionDeGasto('g-pw');
    expect(r.cargos[0].cuenta).toEqual({
      id: CTA_PAYWISE,
      alias: 'Paywise',
      banco: 'Paywise',
      moneda: 'MXN',
      tipo: 'PASARELA',
    });
  });

  it('(h) sin archivo (importado el 16-jul) ⇒ el motivo y quién lo importó; con archivo, quién importó el estado de cuenta y NUNCA storage_path', async () => {
    const db = mundoRev({
      gasto: [
        saesa('g-cozumel', 317.39, 315, { conciliado: true }),
        saesa('g-con', 2231.38, 321, { conciliado: true }),
      ],
      movimiento_bancario: [
        cargo('m-cozumel', 317.39, {
          fecha: '2026-07-01',
          descripcion: 'Aeropuerto de Cozumel',
          estado_cuenta_id: null,
          origen: 'IMPORTADO',
          created_at: '2026-07-17T00:34:09Z',
          created_by: 'u-jimmy',
          gasto_id: 'g-cozumel',
          conciliado: true,
        }),
        conArchivo(
          cargo('m-con', 2231.38, { gasto_id: 'g-con', conciliado: true }),
        ),
      ],
    });
    const { svc } = armar(db);
    const sin = await svc.conciliacionDeGasto('g-cozumel');
    expect(sin.cargos[0]).toMatchObject({
      estado_cuenta: null,
      sin_archivo: 'IMPORTADO_SIN_ARCHIVO',
      creado_at: '2026-07-17T00:34:09Z',
      creado_por: 'Jimmy Chi',
    });
    const con = await svc.conciliacionDeGasto('g-con');
    expect(con.cargos[0].estado_cuenta).toEqual({
      id: ARCHIVO.id,
      filename: 'scotia gastos (6).pdf',
      formato: 'pdf',
      importado_at: '2026-09-29T16:00:00+00:00',
      importado_por: 'Jimmy Chi',
      movimientos_importados: 87,
    });
    expect(con.cargos[0].sin_archivo).toBeNull();
    for (const r of [sin, con]) {
      const json = JSON.stringify(r);
      expect(json).not.toContain('storage_path');
      expect(json).not.toContain('numero_cuenta');
      expect(json).not.toContain('clabe');
    }
  });

  it('(i) SIN_CONCILIAR: sin cargos ni alertas, vista en 0 y el último día por cuenta ACTIVA (best-effort)', async () => {
    const db = mundoRev();
    const { svc } = armar(db);
    const r = await svc.conciliacionDeGasto('g315');
    expect(r).toMatchObject({
      estado: 'SIN_CONCILIAR',
      cargos: [],
      alertas: [],
    });
    expect(r.vista).toMatchObject({ n_partes: 0, suma: 0, faltante: 2801.4 });
    expect(r.ultimos_movimientos).toEqual([
      {
        cuenta: {
          id: CTA,
          alias: 'GASTOS GNRAL',
          banco: 'Scotiabank',
          moneda: 'MXN',
          tipo: 'BANCO',
        },
        ultima_fecha: '2026-09-24',
      },
      {
        cuenta: {
          id: CTA_PAYWISE,
          alias: 'Paywise',
          banco: 'Paywise',
          moneda: 'MXN',
          tipo: 'PASARELA',
        },
        ultima_fecha: null,
      },
      {
        cuenta: {
          id: CTA_USD,
          alias: 'USD',
          banco: 'Scotiabank',
          moneda: 'USD',
          tipo: 'BANCO',
        },
        ultima_fecha: null,
      },
    ]);
    // Falla la lectura de cuentas ⇒ 200 sin ese dato.
    const falla = await armar(db, {
      fallaLectura: ['cuenta_bancaria'],
    }).svc.conciliacionDeGasto('g315');
    expect(falla.estado).toBe('SIN_CONCILIAR');
    expect(falla.ultimos_movimientos).toBeNull();
    // CONCILIADO ⇒ null y CERO lecturas de cuenta_bancaria.
    const w = armar(mundoRev());
    await w.svc.link('m2231', 'g321', USER);
    const desde = w.log.length;
    const c = await w.svc.conciliacionDeGasto('g321');
    expect(c.ultimos_movimientos).toBeNull();
    expect(
      despues(w.log, desde).filter((q) => q.tabla === 'cuenta_bancaria'),
    ).toEqual([]);
  });

  it('(j) marcado conciliado SIN cargos ⇒ CONCILIADO_SIN_CARGOS', async () => {
    const db = mundoRev();
    gasto(db, 'g315').conciliado = true;
    const r = await armar(db).svc.conciliacionDeGasto('g315');
    expect(r.estado).toBe('CONCILIADO');
    expect(r.cargos).toEqual([]);
    expect(r.alertas).toEqual(['CONCILIADO_SIN_CARGOS']);
  });

  it('(k) gasto inexistente ⇒ 404 GASTO_NO_EXISTE', async () => {
    const r = await error(armar(mundoRev()).svc.conciliacionDeGasto('g-nada'));
    expect(r.e).toBeInstanceOf(NotFoundException);
    expect(r.code).toBe('GASTO_NO_EXISTE');
    expect(r.message).toBe('Ese gasto ya no existe: recarga la página.');
  });

  it('(l) ANTI-TOPE: 1,111 gastos y 1,050 partes con max-rows 1000 ⇒ todas', async () => {
    const gastos: Row[] = [];
    const movs: Row[] = [];
    for (let i = 0; i < 1111; i += 1) {
      gastos.push(saesa(`gt${i}`, 10, 315, { conciliado: i < 1050 }));
      if (i < 1050) {
        movs.push(
          conArchivo(
            cargo(`mt${i}`, 10, { gasto_id: `gt${i}`, conciliado: true }),
          ),
        );
      }
    }
    const { svc } = armar(
      mundoRev({ gasto: gastos, movimiento_bancario: movs }),
      {
        maxFilas: 1000,
      },
    );
    const leidos = await svc.leerCargosDeGastos(
      gastos.map((g) => ({ id: g.id as string, moneda: 'MXN' })),
    );
    expect(leidos.size).toBe(1111);
    const total = [...leidos.values()].reduce((a, v) => a + v.cargos.length, 0);
    expect(total).toBe(1050);
    expect(leidos.get('gt1110')).toMatchObject({
      fuente: 'PUENTE',
      cargos: [],
    });
  }, 30_000);

  it('(m) falla la lectura de gastos de anotarPartes ⇒ lote.gastos null y LOTE_SIN_DETALLE; lo demás intacto', async () => {
    const w = armar(mundoRev());
    await w.svc.linkGastos('m8404', ['g315', 'g319', 'g326'], USER);
    const { svc } = armar(w.db, {
      fallaConsulta: (tabla, texto) =>
        tabla === 'gasto' &&
        texto.includes(
          'select(id, monto, moneda, categoria, fecha_gasto, vuelo_id, lugar, notas, medio_pago,',
        ),
    });
    const r = await svc.conciliacionDeGasto('g319');
    expect(r.estado).toBe('CONCILIADO');
    expect(r.cargos[0].lote).toEqual({
      gastos_n: 3,
      gastos: null,
      gastos_suma: null,
      gastos_diferencia: null,
    });
    expect(r.cargos[0].parte.monto_parte).toBe(2801.4);
    expect(r.alertas).toEqual(['LOTE_SIN_DETALLE']);
  });

  it('(n) una lectura PRINCIPAL caída (movimientos, puente o vista) LANZA: jamás «sin cargos»', async () => {
    const w = armar(mundoRev());
    await w.svc.link('m2231', 'g321', USER);
    for (const tabla of [
      'movimiento_bancario',
      TABLA_PARTES,
      VISTA_CONCILIACION,
    ]) {
      const { svc } = armar(w.db, { fallaLectura: [tabla] });
      await expect(svc.conciliacionDeGasto('g321')).rejects.toThrow('caída');
    }
  });

  it('(o) orden_archivo SOLO con su sonda', async () => {
    const con = armar(mundoRev());
    await con.svc.link('m2231', 'g321', USER);
    const d1 = con.log.length;
    await con.svc.conciliacionDeGasto('g321');
    expect(
      despues(con.log, d1).some(
        (q) =>
          q.tabla === 'movimiento_bancario' &&
          q.texto.includes(', gastos_n, orden_archivo)'),
      ),
    ).toBe(true);
    const sin = armar(con.db, { sinOrdenArchivo: true });
    const r = await sin.svc.conciliacionDeGasto('g321');
    expect(r.cargos[0].orden_archivo).toBeNull();
    expect(
      sin.log.filter(
        (q) =>
          /orden_archivo/.test(q.texto) &&
          q.texto.trim() !== 'select(orden_archivo)',
      ),
    ).toEqual([]);
  });

  it('(p)(r) ningún select nombra cobros_n, storage_path, numero_cuenta ni clabe; cero escrituras', async () => {
    const w = armar(mundoRev());
    await w.svc.linkGastos('m8404', ['g315', 'g319', 'g326'], USER);
    const desde = w.log.length;
    await w.svc.conciliacionDeGasto('g319');
    await w.svc.conciliacionDeGasto('g315');
    const qs = despues(w.log, desde);
    expect(qs.length).toBeGreaterThan(0);
    for (const q of qs) {
      expect(q.texto).not.toMatch(/cobros_n|storage_path|numero_cuenta|clabe/);
      expect(q.texto).not.toMatch(/update\(|insert\(|delete\(/);
      expect(q.tabla.startsWith('rpc:')).toBe(false);
    }
  });

  it('(q) {vista: false} no consulta v_gasto_conciliacion', async () => {
    const w = armar(mundoRev());
    await w.svc.link('m2231', 'g321', USER);
    const desde = w.log.length;
    const leidos = await w.svc.leerCargosDeGastos(
      [{ id: 'g321', moneda: 'MXN' }],
      { vista: false },
    );
    expect(leidos.get('g321')).toMatchObject({ fuente: 'PUENTE', vista: null });
    expect(leidos.get('g321')!.cargos).toHaveLength(1);
    expect(
      despues(w.log, desde).filter((q) => q.tabla === VISTA_CONCILIACION),
    ).toEqual([]);
  });
});
