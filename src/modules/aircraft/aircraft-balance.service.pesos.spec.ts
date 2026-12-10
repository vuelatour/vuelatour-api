// Dependencias de inyección que arrastran módulos pesados: fuera del spec.
jest.mock('../pyservices/pyservices.service', () => ({
  PyservicesService: class {},
}));
jest.mock('../inventory/inventory.service', () => ({
  InventoryService: class {},
}));
jest.mock('./aircraft.service', () => ({ AircraftService: class {} }));
jest.mock('../tipo-cambio/tipo-cambio.service', () => ({
  TipoCambioService: class {},
  fuenteTcLegible: (f: string | null | undefined) =>
    f === 'OPEN_ER_API' ? 'open.er-api' : (f ?? 'TC oficial'),
}));
// Sin la migración del cierre de mes (el eje de siempre).
jest.mock('../../common/cierre-mes-disponible.util', () => ({
  ...jest.requireActual<Record<string, unknown>>(
    '../../common/cierre-mes-disponible.util',
  ),
  cierreMesDisponible: jest.fn(() => Promise.resolve(false)),
}));

import * as fs from 'fs';
import * as path from 'path';
import { AircraftBalanceService } from './aircraft-balance.service';
import { NOTA_PESOS_BALANCE_EMPRESA_SIN_TIENDA } from './balance-empresa.util';
import type { SupabaseService } from '../supabase/supabase.service';
import type {
  BalanceAvionPayload,
  BalanceEmpresaBloquePayload,
} from '../pyservices/pyservices.service';
import {
  AV,
  DESDE,
  HASTA,
  gastoBase,
  type Fila,
} from './libros-pago-vendedor.fixture-spec';
import {
  AV2,
  TC_OFICIAL_PESOS,
  fakeSupabaseReparto,
  mundoPesos,
} from '../profit-sharing/reparto-pesos.fixture-spec';

/**
 * BALANCE POR AVIÓN Y GENERAL EN PESOS (18/19-oct-2026, API 0.0.94,
 * invariante 92). Pedido del cliente: «en los balances (balance general y
 * por avión) debe venir todo en pesos … y que los dólares solo sean
 * informativos». PESOS REALES: la MISMA cascada del bloque `balance` con lo
 * que el libro YA tiene en pesos —GANANCIA MXN de las filas, el TOTAL MXN de
 * cada hoja, el NETO MXN de «Otros ingresos» y el POR COBRAR MXN—; ningún
 * T.C. único. Todo es ADITIVO: sin las llaves nuevas, los libros salen BYTE
 * A BYTE como en el 0.0.93 (golden capturado con el código del 0.0.93 sobre
 * el MISMO mundo del reparto en pesos).
 */

const GOLDEN = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, '../profit-sharing/libros-pesos.golden-0101.json'),
    'utf8',
  ),
) as Record<string, unknown>;

const r2 = (x: number) => Math.round(x * 100) / 100;

type General = {
  balance_en_pesos?: true;
  consolidado: BalanceAvionPayload;
  aviones: BalanceAvionPayload[];
  empresa: BalanceEmpresaBloquePayload;
};

function servicio(
  m: Record<string, Fila[]>,
  mapa: Record<string, number> | null,
) {
  const f = fakeSupabaseReparto(m);
  const enviados: { individual?: BalanceAvionPayload; general?: General } = {};
  const service = new AircraftBalanceService(
    f.supabase as unknown as SupabaseService,
    {
      generateBalanceAvionXlsx: (p: BalanceAvionPayload) => {
        enviados.individual = p;
        return Promise.resolve(Buffer.from('x'));
      },
      generateBalanceGeneralXlsx: (p: General) => {
        enviados.general = p;
        return Promise.resolve(Buffer.from('x'));
      },
    } as never,
    { proximoServicio: () => null } as never,
    {
      oficialDetallePara: (dia: string) => {
        const tc = mapa?.[dia];
        return Promise.resolve(
          tc == null ? null : { tc, fecha_dato: dia, fuente: 'OPEN_ER_API' },
        );
      },
    } as never,
    { resumenTiendita: () => Promise.resolve({ items: [] }) } as never,
  );
  return { service, enviados };
}

async function libro(
  m: Record<string, Fila[]> = mundoPesos(),
  avion: string = AV,
  mapa: Record<string, number> | null = TC_OFICIAL_PESOS,
): Promise<BalanceAvionPayload> {
  const s = servicio(m, mapa);
  await s.service.xlsx(avion, DESDE, HASTA);
  return s.enviados.individual!;
}

async function general(
  m: Record<string, Fila[]> = mundoPesos(),
  mapa: Record<string, number> | null = TC_OFICIAL_PESOS,
): Promise<General> {
  const s = servicio(m, mapa);
  await s.service.xlsxGeneral(DESDE, HASTA);
  return s.enviados.general!;
}

/** El bloque `balance` sin la cascada en pesos (antes no tenía `*_mxn`). */
function limpiarBloque(b: Record<string, unknown> | undefined): void {
  if (!b) return;
  for (const k of Object.keys(b)) if (k.endsWith('_mxn')) delete b[k];
  for (const s of (b.socios as Array<Record<string, unknown>>) ?? []) {
    delete s.monto_mxn;
    // Invariante 99 (20-oct-2026): la reserva por socio, aditiva.
    delete s.utilidad_usd;
    delete s.utilidad_mxn;
    delete s.reserva_usd;
    delete s.reserva_mxn;
    delete s.descuenta_reserva;
  }
}

/** Un libro de avión sin lo del 0.0.94 (y sin el sello de la fecha). */
function libroSinPesos(p: unknown): Record<string, unknown> {
  const c = JSON.parse(JSON.stringify(p)) as Record<string, unknown>;
  delete c.generado;
  delete c.balance_en_pesos;
  limpiarBloque(c.balance as Record<string, unknown>);
  return c;
}

/** El general sin lo del 0.0.94 (raíz, libros, consolidado y VUELATOUR). */
function generalSinPesos(g: unknown): Record<string, unknown> {
  const c = JSON.parse(JSON.stringify(g)) as Record<string, unknown>;
  delete c.generado;
  delete c.balance_en_pesos;
  c.aviones = (c.aviones as unknown[]).map(libroSinPesos);
  c.consolidado = libroSinPesos(c.consolidado);
  const e = c.empresa as Record<string, unknown>;
  for (const p of e.participaciones as Array<Record<string, unknown>>) {
    delete p.monto_mxn;
  }
  for (const k of [
    'participacion_mxn',
    'ingresos_propios_mxn',
    'pagos_vendedor_mxn',
    'otros_gastos_empresa_mxn',
    'tienda_utilidad_mxn',
    'resultado_mxn',
    'nota_pesos',
  ])
    delete e[k];
  return c;
}

/**
 * USD GASTO POR GASTO (19-oct-2026, API 0.0.98, invariante 96, regla B): los
 * dólares INFORMATIVOS del libro ya no son «pesos ÷ un T.C.» sino la MISMA
 * conversión del reparto (cada gasto con su T.C. propio ?? oficial de SU
 * día). Estas son EXACTAMENTE las celdas que cambian contra el golden del
 * 0.0.93 (`ruta: antes -> ahora`); ningún peso se mueve. Comprobación con el
 * reparto del MISMO mundo: utilidad cobrada 4,838.80 = saldo del reparto
 * 4,348.80 + reserva de overhaul 140 + fijos prorrateados 350 (las dos
 * restas que el balance no hace).
 */
const CAMBIOS_0098_INDIVIDUAL = [
  'ind.vuelos.0.costo_usd: 195 -> 200',
  'ind.vuelos.0.costo_usd_siva: 168.1 -> 172.41',
  'ind.vuelos.0.iva_pagado_usd: 26.9 -> 27.59',
  'ind.vuelos.0.ganancia_usd: 1789.3 -> 1784.3',
  'ind.vuelos.0.costo_hr_usd: 97.5 -> 100',
  'ind.vuelos.0.costo_hr_usd_siva: 84.05 -> 86.21',
  'ind.totales.ganancia_usd: 3259.3 -> 3254.3',
  'ind.totales.costo_hr_prom_usd: 97.5 -> 100',
  'ind.permisos.usd: 26.14 -> 27.78',
  'ind.permisos.usd_hr: 7.47 -> 7.94',
  'ind.combustible.usd: 156.86 -> 167.6',
  'ind.combustible.usd_hr: 44.82 -> 47.89',
  'ind.balance.utilidad_antes_usd: 3259.3 -> 3254.3',
  'ind.balance.combustible_usd: 156.86 -> 167.6',
  'ind.balance.permisos_usd: 26.14 -> 27.78',
  // Las dos de la cascada traen además los 140 USD de la reserva de overhaul
  // que resta EN la cascada desde el 9-nov-2026 (invariante 125).
  'ind.balance.utilidad_despues_usd: 5562.46 -> 5405.08',
  'ind.balance.utilidad_cobrada_usd: 4856.18 -> 4698.8',
  // 6-nov-2026 (invariante 121): a cada socio se le descuenta su reserva
  // (82.71 / 57.29 USD) de lo que recibe: 2,858.76 ⇒ 2,776.05 y 1,980.04 ⇒ 1,922.75.
  'ind.balance.socios.0.monto_usd: 2869.03 -> 2776.05',
  'ind.balance.socios.1.monto_usd: 1987.15 -> 1922.75',
  'ind.balance.utilidad_antes_comisiones_usd: 3305 -> 3300',
];
const CAMBIOS_0098_GENERAL = [
  'gen.consolidado.vuelos.0.costo_usd: 195 -> 200',
  'gen.consolidado.vuelos.0.costo_usd_siva: 168.1 -> 172.41',
  'gen.consolidado.vuelos.0.iva_pagado_usd: 26.9 -> 27.59',
  'gen.consolidado.vuelos.0.ganancia_usd: 1789.3 -> 1784.3',
  'gen.consolidado.vuelos.0.costo_hr_usd: 97.5 -> 100',
  'gen.consolidado.vuelos.0.costo_hr_usd_siva: 84.05 -> 86.21',
  'gen.consolidado.totales.ganancia_usd: 3259.3 -> 3254.3',
  'gen.consolidado.totales.costo_hr_prom_usd: 97.5 -> 100',
  'gen.consolidado.permisos.usd: 26.14 -> 27.78',
  'gen.consolidado.permisos.usd_hr: 7.47 -> 7.94',
  'gen.consolidado.combustible.usd: 156.86 -> 167.6',
  'gen.consolidado.combustible.usd_hr: 44.82 -> 47.89',
  'gen.aviones.0.vuelos.0.costo_usd: 195 -> 200',
  'gen.aviones.0.vuelos.0.costo_usd_siva: 168.1 -> 172.41',
  'gen.aviones.0.vuelos.0.iva_pagado_usd: 26.9 -> 27.59',
  'gen.aviones.0.vuelos.0.ganancia_usd: 1789.3 -> 1784.3',
  'gen.aviones.0.vuelos.0.costo_hr_usd: 97.5 -> 100',
  'gen.aviones.0.vuelos.0.costo_hr_usd_siva: 84.05 -> 86.21',
  'gen.aviones.0.totales.ganancia_usd: 3259.3 -> 3254.3',
  'gen.aviones.0.totales.costo_hr_prom_usd: 97.5 -> 100',
  'gen.aviones.0.permisos.usd: 26.14 -> 27.78',
  'gen.aviones.0.permisos.usd_hr: 7.47 -> 7.94',
  'gen.aviones.0.combustible.usd: 156.86 -> 167.6',
  'gen.aviones.0.combustible.usd_hr: 44.82 -> 47.89',
  'gen.aviones.0.balance.utilidad_antes_usd: 3259.3 -> 3254.3',
  'gen.aviones.0.balance.combustible_usd: 156.86 -> 167.6',
  'gen.aviones.0.balance.permisos_usd: 26.14 -> 27.78',
  // Con los 140 USD de la reserva de overhaul (invariante 125), como arriba.
  'gen.aviones.0.balance.utilidad_despues_usd: 5562.46 -> 5405.08',
  'gen.aviones.0.balance.utilidad_cobrada_usd: 4856.18 -> 4698.8',
  // 6-nov-2026 (invariante 121): netos de la reserva de cada socio.
  'gen.aviones.0.balance.socios.0.monto_usd: 2869.03 -> 2776.05',
  'gen.aviones.0.balance.socios.1.monto_usd: 1987.15 -> 1922.75',
  'gen.aviones.0.balance.utilidad_antes_comisiones_usd: 3305 -> 3300',
  'gen.empresa.participaciones.0.monto_usd: 2869.03 -> 2776.05',
  'gen.empresa.participacion_usd: 2869.03 -> 2776.05',
  'gen.empresa.resultado_usd: 2301.28 -> 2208.3',
];

/**
 * CASCADA DEL BALANCE (20-oct-2026, API 0.0.101, invariante 99): el gasto en
 * USD SIN T.C. propio se pasa a pesos con el oficial de SU día (la MISMA
 * conversión del reparto) y ya no con el T.C. promedio del mes. Son las
 * ÚNICAS celdas EN PESOS que se mueven contra el golden: 100 USD × 18.40 =
 * 1,840 en vez de 100 × 19.125 = 1,912.50. Así los indirectos del balance
 * son los mismos pesos del reparto (el cliente vio que «no cuadraban»).
 */
const CAMBIOS_0101_INDIVIDUAL = [
  'ind.gastos_indirectos.filas.0.monto_mxn: 1912.5 -> 1840',
  'ind.gastos_indirectos.total_mxn: 1912.5 -> 1840',
];
const CAMBIOS_0101_GENERAL = [
  'gen.consolidado.gastos_indirectos.filas.0.monto_mxn: 1912.5 -> 1840',
  'gen.consolidado.gastos_indirectos.total_mxn: 1912.5 -> 1840',
  'gen.aviones.0.gastos_indirectos.filas.0.monto_mxn: 1912.5 -> 1840',
  'gen.aviones.0.gastos_indirectos.total_mxn: 1912.5 -> 1840',
];

/**
 * CLAVES SIN APODO EN LOS DOCUMENTOS (23-oct-2026, API 0.0.105, invariante
 * 106): SOLO ETIQUETAS. La CLAVE de la maestra pasa de «#501 · Leticia León
 * Alvarado» a «#501» (el cliente ya viaja en su columna), la de «otros
 * movimientos» de «vtleticia501» a «#501», y cada fila de vuelo gana
 * `consecutivo_cliente` (null en este mundo: sin la migración del ID) y, en
 * «otros movimientos», `cliente` y `ruta`. Ningún peso ni dólar se mueve:
 * estas son EXACTAMENTE las celdas que cambian contra el golden del 0.0.93.
 */
const CAMBIOS_0105_INDIVIDUAL = [
  'ind.vuelos.0.clave: "#501 · Leticia León Alvarado" -> "#501"',
  'ind.vuelos.0.consecutivo_cliente: undefined -> null',
  'ind.vuelos.1.clave: "#502 · Leticia León Alvarado" -> "#502"',
  'ind.vuelos.1.consecutivo_cliente: undefined -> null',
];
const CAMBIOS_0105_GENERAL = [
  'gen.aviones.0.vuelos.0.clave: "#501 · Leticia León Alvarado" -> "#501"',
  'gen.aviones.0.vuelos.0.consecutivo_cliente: undefined -> null',
  'gen.aviones.0.vuelos.1.clave: "#502 · Leticia León Alvarado" -> "#502"',
  'gen.aviones.0.vuelos.1.consecutivo_cliente: undefined -> null',
  'gen.consolidado.otros_movimientos.filas.0.clave: "vtleticia501" -> "#501"',
  'gen.consolidado.otros_movimientos.filas.0.cliente: undefined -> "Leticia León Alvarado"',
  'gen.consolidado.otros_movimientos.filas.0.consecutivo_cliente: undefined -> null',
  'gen.consolidado.otros_movimientos.filas.0.ruta: undefined -> "CUN-MID"',
  'gen.consolidado.vuelos.0.clave: "#501 · Leticia León Alvarado" -> "#501"',
  'gen.consolidado.vuelos.0.consecutivo_cliente: undefined -> null',
  'gen.consolidado.vuelos.1.clave: "#502 · Leticia León Alvarado" -> "#502"',
  'gen.consolidado.vuelos.1.consecutivo_cliente: undefined -> null',
];

/**
 * COSTO DEL OPERADOR EXTERNO ESTIMADO (5-nov-2026, API 0.0.121, invariante
 * 117): SOLO UNA BANDERA por fila de vuelo (`costo_operador_estimado`, false
 * en este mundo: ningún vuelo es externo). Ningún peso ni dólar se mueve.
 */
const CAMBIOS_0121_INDIVIDUAL = [
  'ind.vuelos.0.costo_operador_estimado: undefined -> false',
  'ind.vuelos.1.costo_operador_estimado: undefined -> false',
];
const CAMBIOS_0121_GENERAL = [
  'gen.aviones.0.vuelos.0.costo_operador_estimado: undefined -> false',
  'gen.aviones.0.vuelos.1.costo_operador_estimado: undefined -> false',
  'gen.consolidado.vuelos.0.costo_operador_estimado: undefined -> false',
  'gen.consolidado.vuelos.1.costo_operador_estimado: undefined -> false',
];

/**
 * FECHAS EN DD/MM/AAAA (6-nov-2026, API 0.0.124, invariante 120): la etiqueta
 * «Vuelo #501 (10-sep CUN-MID)» de los pendientes pasa a «(10/09/2026 CUN-MID)».
 * Solo texto; ningún peso ni dólar se mueve.
 */
const CAMBIOS_0124_INDIVIDUAL = [
  'ind.pendientes.1: "Vuelo #501 (10-sep CUN-MID): sin desglose canónico (snapshot viejo): partición estimada con columnas" -> "Vuelo #501 (10/09/2026 CUN-MID): sin desglose canónico (snapshot viejo): partición estimada con columnas"',
  'ind.pendientes.2: "Vuelo #501 (10-sep CUN-MID): comisión del vendedor cotizada ($80.00 USD) sin pago capturado — captúralo en Gastos ligado a este vuelo como «Comisión del vendedor (avión)» si lo carga el avión (resta en su columna COMISIONES) o como «Comisión del vendedor (VuelaTour)» si lo paga VuelaTour (\'otros movimientos\' del Balance general)" -> "Vuelo #501 (10/09/2026 CUN-MID): comisión del vendedor cotizada ($80.00 USD) sin pago capturado — captúralo en Gastos ligado a este vuelo como «Comisión del vendedor (avión)» si lo carga el avión (resta en su columna COMISIONES) o como «Comisión del vendedor (VuelaTour)» si lo paga VuelaTour (\'otros movimientos\' del Balance general)"',
];
const CAMBIOS_0124_GENERAL = [
  'gen.aviones.0.pendientes.0: "Vuelo #501 (10-sep CUN-MID): sin desglose canónico (snapshot viejo): partición estimada con columnas" -> "Vuelo #501 (10/09/2026 CUN-MID): sin desglose canónico (snapshot viejo): partición estimada con columnas"',
  'gen.aviones.0.pendientes.1: "Vuelo #501 (10-sep CUN-MID): comisión del vendedor cotizada ($80.00 USD) sin pago capturado — captúralo en Gastos ligado a este vuelo como «Comisión del vendedor (avión)» si lo carga el avión (resta en su columna COMISIONES) o como «Comisión del vendedor (VuelaTour)» si lo paga VuelaTour (\'otros movimientos\' del Balance general)" -> "Vuelo #501 (10/09/2026 CUN-MID): comisión del vendedor cotizada ($80.00 USD) sin pago capturado — captúralo en Gastos ligado a este vuelo como «Comisión del vendedor (avión)» si lo carga el avión (resta en su columna COMISIONES) o como «Comisión del vendedor (VuelaTour)» si lo paga VuelaTour (\'otros movimientos\' del Balance general)"',
  'gen.consolidado.pendientes.1: "XB-TST: Vuelo #501 (10-sep CUN-MID): sin desglose canónico (snapshot viejo): partición estimada con columnas" -> "XB-TST: Vuelo #501 (10/09/2026 CUN-MID): sin desglose canónico (snapshot viejo): partición estimada con columnas"',
  'gen.consolidado.pendientes.2: "XB-TST: Vuelo #501 (10-sep CUN-MID): comisión del vendedor cotizada ($80.00 USD) sin pago capturado — captúralo en Gastos ligado a este vuelo como «Comisión del vendedor (avión)» si lo carga el avión (resta en su columna COMISIONES) o como «Comisión del vendedor (VuelaTour)» si lo paga VuelaTour (\'otros movimientos\' del Balance general)" -> "XB-TST: Vuelo #501 (10/09/2026 CUN-MID): comisión del vendedor cotizada ($80.00 USD) sin pago capturado — captúralo en Gastos ligado a este vuelo como «Comisión del vendedor (avión)» si lo carga el avión (resta en su columna COMISIONES) o como «Comisión del vendedor (VuelaTour)» si lo paga VuelaTour (\'otros movimientos\' del Balance general)"',
];

/**
 * Lo ADITIVO del 0.0.98 (bandera, reserva, ganancia antes de comisiones) y
 * la bandera del 0.0.129 (`reserva_overhaul_en_cascada`, invariante 125; la
 * resta de la reserva en la cascada SÍ queda en las listas de cambios de
 * arriba y sus números los prueba `aircraft-balance.service.reserva.spec`).
 */
function quitar0098(p: Record<string, unknown> | undefined): void {
  if (!p) return;
  delete p.usd_por_gasto;
  const b = p.balance as Record<string, unknown> | undefined;
  if (b)
    for (const k of Object.keys(b))
      if (k.startsWith('reserva_overhaul_')) delete b[k];
  for (const v of (p.vuelos as Array<Record<string, unknown>>) ?? [])
    delete v.ganancia_antes_comisiones_usd;
}

/**
 * Lo ADITIVO de las ENTREGAS A SOCIOS (21-oct-2026, invariante 100): por
 * socio lo entregado / por entregar y, en el bloque, las dos Σ. Sin entregas
 * en el mundo valen 0 (y por entregar = el monto en pesos): sus números los
 * prueba `aircraft-balance.service.entregas-socios.spec`.
 */
function quitarEntregasSocios(p: Record<string, unknown> | undefined): void {
  if (!p) return;
  const b = p.balance as Record<string, unknown> | undefined;
  if (!b) return;
  delete b.entregado_socios_mxn;
  delete b.por_entregar_socios_mxn;
  for (const s of (b.socios as Array<Record<string, unknown>>) ?? []) {
    delete s.entregado_mxn;
    delete s.entregado_usd;
    delete s.entregas;
    delete s.por_entregar_mxn;
  }
}

/** Rutas donde `a` (hoy) difiere de `b` (golden): `ruta: antes -> ahora`. */
function difs(a: unknown, b: unknown, ruta = '', out: string[] = []): string[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return out;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const x = a as Record<string, unknown>;
    const y = b as Record<string, unknown>;
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)]))
      difs(x[k], y[k], ruta ? `${ruta}.${k}` : k, out);
    return out;
  }
  out.push(`${ruta}: ${JSON.stringify(b)} -> ${JSON.stringify(a)}`);
  return out;
}

const LLAVES_PESOS_BLOQUE = [
  'utilidad_antes_mxn',
  'combustible_mxn',
  'gastos_indirectos_mxn',
  'refacciones_mxn',
  'otros_mxn',
  'permisos_mxn',
  'otros_ingresos_avion_mxn',
  'utilidad_despues_mxn',
  'por_cobrar_mxn',
  'utilidad_cobrada_mxn',
  'comisiones_mxn',
  'utilidad_antes_comisiones_mxn',
];

/**
 * LA TIENDA LLEVA SU PROPIO BALANCE (10-dic-2026, API 0.0.159, invariante
 * 153): el general ya no trae la hoja «inventario» (en este mundo el mock
 * la devolvía vacía) y el bloque de empresa lo dice con `tienda_aparte`.
 * Ningún número del general cambia por esto en este mundo (sin ventas de
 * tienda y sin gastos de la tienda).
 */
const FRASE_TIENDA_NOTA_0159 = ' Tienda: sin inventario en el periodo.';
const CAMBIOS_0159_GENERAL = [
  'gen.empresa.tienda_aparte: undefined -> true',
  'gen.inventario: {"items":[]} -> undefined',
];

describe('Balance EN PESOS (invariante 92) — los dólares de siempre', () => {
  it('GOLDEN: el libro individual sin lo del 0.0.94 es el del 0.0.93 salvo los dólares gasto por gasto del 0.0.98, el USD sin T.C. al oficial del día del 0.0.101 y las etiquetas sin apodo del 0.0.105', async () => {
    const hoy = libroSinPesos(await libro());
    quitar0098(hoy);
    quitarEntregasSocios(hoy);
    expect(difs(hoy, GOLDEN.balance_individual, 'ind').sort()).toEqual(
      [
        ...CAMBIOS_0098_INDIVIDUAL,
        ...CAMBIOS_0101_INDIVIDUAL,
        ...CAMBIOS_0105_INDIVIDUAL,
        ...CAMBIOS_0121_INDIVIDUAL,
        ...CAMBIOS_0124_INDIVIDUAL,
      ].sort(),
    );
  });

  it('GOLDEN: el general sin lo del 0.0.94 es el del 0.0.93 salvo los dólares gasto por gasto del 0.0.98, el USD sin T.C. al oficial del día del 0.0.101 y las etiquetas sin apodo del 0.0.105', async () => {
    const hoy = generalSinPesos(await general());
    delete hoy.usd_por_gasto;
    quitar0098(hoy.consolidado as Record<string, unknown>);
    for (const a of hoy.aviones as Array<Record<string, unknown>>) {
      quitar0098(a);
      quitarEntregasSocios(a);
    }
    // LA TIENDA LLEVA SU PROPIO BALANCE (10-dic-2026, API 0.0.159,
    // invariante 153): la nota del bloque de empresa pierde SOLO la frase de
    // la tienda (se comprueba contra la dorada, byte a byte, y se regresa a
    // la de antes) y las otras dos diferencias van en la lista. La nota en
    // pesos (llave del 0.0.94, aquí ya retirada) se prueba más abajo.
    const empresaHoy = hoy.empresa as Record<string, unknown>;
    const empresaDorada = (
      GOLDEN.balance_general as { empresa: Record<string, unknown> }
    ).empresa;
    expect(empresaHoy.nota).toBe(
      String(empresaDorada.nota).replace(FRASE_TIENDA_NOTA_0159, ''),
    );
    empresaHoy.nota = empresaDorada.nota;
    expect(difs(hoy, GOLDEN.balance_general, 'gen').sort()).toEqual(
      [
        ...CAMBIOS_0098_GENERAL,
        ...CAMBIOS_0101_GENERAL,
        ...CAMBIOS_0105_GENERAL,
        ...CAMBIOS_0121_GENERAL,
        ...CAMBIOS_0124_GENERAL,
        ...CAMBIOS_0159_GENERAL,
      ].sort(),
    );
  });

  it('la bandera `balance_en_pesos` viaja en el libro individual, en la RAÍZ del general y en cada `aviones[]`; el consolidado FLOTA no la lleva', async () => {
    expect((await libro()).balance_en_pesos).toBe(true);
    const g = await general();
    expect(g.balance_en_pesos).toBe(true);
    expect(g.aviones.every((a) => a.balance_en_pesos === true)).toBe(true);
    expect('balance_en_pesos' in g.consolidado).toBe(false);
  });
});

describe('Balance EN PESOS — la cascada del bloque `balance`', () => {
  it('XB-TST: misma cascada con las celdas MXN del libro (GANANCIA, TOTAL de cada hoja, NETO de otros ingresos, POR COBRAR)', async () => {
    const p = await libro();
    const b = p.balance;
    expect(b.utilidad_antes_mxn).toBe(p.totales.ganancia_mxn);
    // GAS 3,000 MXN (hoja «combustible»), PERMISO 500 MXN, REFACCION 100
    // USD × el T.C. de las hojas (Gastos Indirectos) y ING-14 46,550.80.
    expect(b.combustible_mxn).toBe(3000);
    expect(b.combustible_mxn).toBe(r2(p.combustible!.total_mxn));
    expect(b.gastos_indirectos_mxn).toBe(r2(p.gastos_indirectos.total_mxn));
    expect(b.refacciones_mxn).toBe(r2(p.refacciones!.total_mxn));
    expect(b.otros_mxn).toBe(r2(p.otros_gastos.total_mxn));
    expect(b.permisos_mxn).toBe(500);
    expect(b.otros_ingresos_avion_mxn).toBe(46550.8);
    expect(b.utilidad_despues_mxn).toBe(
      r2(
        b.utilidad_antes_mxn! -
          b.combustible_mxn! -
          b.gastos_indirectos_mxn! -
          b.refacciones_mxn! -
          b.otros_mxn! -
          b.permisos_mxn! -
          b.reserva_overhaul_mxn! +
          b.otros_ingresos_avion_mxn!,
      ),
    );
    expect(b.por_cobrar_mxn).toBe(p.totales.por_cobrar_mxn);
    expect(b.utilidad_cobrada_mxn).toBe(
      r2(b.utilidad_despues_mxn! - b.por_cobrar_mxn!),
    );
    // Socios (invariante 125, API 0.0.130): `utilidad_mxn` = su % de la
    // cobrada ANTES de la reserva, `reserva_mxn` su parte y `monto_mxn` =
    // utilidad − reserva, exacto por renglón (lo que se transfiere).
    for (const s of b.socios) {
      expect(s.utilidad_mxn).toBe(
        r2(
          (s.porcentaje / 100) *
            r2(b.utilidad_cobrada_mxn! + b.reserva_overhaul_mxn!),
        ),
      );
      expect(s.reserva_mxn).toBe(
        r2((s.porcentaje / 100) * b.reserva_overhaul_mxn!),
      );
      expect(s.monto_mxn).toBe(r2(s.utilidad_mxn! - s.reserva_mxn!));
    }
  });

  it('comisiones en pesos (solo con la regla): Σ COMISIONES MXN de las filas y la utilidad antes de ellas', async () => {
    const p = await libro();
    const b = p.balance;
    // #501: 350 × 2000/2230 = 313.90; #502: 30 USD × 18.25 = 547.50.
    expect(b.comisiones_mxn).toBe(861.4);
    expect(b.comisiones_mxn).toBe(
      r2(
        p.vuelos.reduce(
          (s, v) =>
            v.ganancia_mxn != null && v.comisiones_mxn != null
              ? s + v.comisiones_mxn
              : s,
          0,
        ),
      ),
    );
    expect(b.utilidad_antes_comisiones_mxn).toBe(
      r2(b.utilidad_antes_mxn! + 861.4),
    );
  });

  it('orden: las llaves en pesos van ANTES de las que los specs fijan como las últimas del bloque', async () => {
    const b = (await libro()).balance;
    const llaves = Object.keys(b);
    for (const k of LLAVES_PESOS_BLOQUE) expect(llaves).toContain(k);
    expect(llaves.slice(-3)).toEqual([
      'comisiones_usd',
      'utilidad_antes_comisiones_usd',
      'otros_ingresos_avion_usd',
    ]);
  });

  it('null se PROPAGA: una hoja con una fila sin pesos deja vacía la cascada en pesos y los socios (avión sin vuelos ni oficial del cierre)', async () => {
    const m = mundoPesos();
    m.gasto = [
      ...m.gasto,
      {
        ...gastoBase,
        id: 'g-dos-usd',
        aeronave_id: AV2,
        categoria: 'REFACCION',
        moneda: 'USD',
        monto: 50,
      },
    ];
    const b = (await libro(m, AV2, null)).balance;
    expect(b.gastos_indirectos_mxn).toBeNull();
    expect(b.utilidad_despues_mxn).toBeNull();
    expect(b.utilidad_cobrada_mxn).toBeNull();
    expect(b.socios.every((s) => s.monto_mxn === null)).toBe(true);
  });
});

describe('Balance general EN PESOS — bloques de avión y VUELATOUR (empresa)', () => {
  it('el bloque de cada avión es el MISMO de su libro individual (también en pesos)', async () => {
    const g = await general();
    // El XB-DOS (sin vuelos ni gastos del avión) no entra al general.
    expect(g.aviones.map((a) => a.matricula)).toEqual(['XB-TST']);
    const ID: Record<string, string> = { 'XB-TST': AV, 'XB-DOS': AV2 };
    for (const bloque of g.aviones) {
      const ind = await libro(mundoPesos(), ID[bloque.matricula]);
      expect(bloque.balance).toEqual(ind.balance);
      expect(bloque.balance.utilidad_cobrada_mxn).not.toBeNull();
    }
  });

  it('VUELATOUR en pesos: participación (celda MXN de la socia), columnas MXN de «otros movimientos», «otros gastos» MXN, tienda vacía y su nota', async () => {
    const g = await general();
    const e = g.empresa;
    const socias = g.aviones.flatMap((a) =>
      a.balance.socios.filter((s) => s.es_empresa),
    );
    expect(e.participaciones.map((p) => p.monto_mxn)).toEqual(
      socias.map((s) => s.monto_mxn),
    );
    expect(e.participacion_mxn).toBe(
      r2(socias.reduce((s, x) => s + (x.monto_mxn ?? 0), 0)),
    );
    const om = g.consolidado.otros_movimientos!;
    const filas = [...om.filas, ...om.filas_sueltas];
    expect(e.ingresos_propios_mxn).toBe(
      r2(filas.reduce((s, f) => s + (f.ingreso_mxn ?? 0), 0)),
    );
    expect(e.pagos_vendedor_mxn).toBe(
      r2(filas.reduce((s, f) => s + (f.egreso_mxn ?? 0), 0)),
    );
    expect(e.otros_gastos_empresa_mxn).toBe(
      r2(
        (g as unknown as { gastos_empresa: { total_mxn: number } })
          .gastos_empresa.total_mxn,
      ),
    );
    // Sin inventario en el periodo: celda vacía (no anula el resultado).
    expect(e.tienda_utilidad_mxn).toBeNull();
    expect(e.resultado_mxn).toBe(
      r2(
        e.participacion_mxn! +
          e.ingresos_propios_mxn! -
          e.pagos_vendedor_mxn! -
          e.otros_gastos_empresa_mxn!,
      ),
    );
    // La tienda lleva su propio balance (invariante 153): la nota no la nombra.
    expect(e.nota_pesos).toBe(NOTA_PESOS_BALANCE_EMPRESA_SIN_TIENDA);
  });
});
