/**
 * BALANCE DE LA TIENDA «AIR SHOP» (10-dic-2026, API 0.0.159, invariante 153).
 *
 * La tienda es otro negocio: tiene sus ventas (lo que le cargó a los
 * aviones), su costo, sus gastos propios y su resultado. Este archivo es
 * PURO (con spec): recibe números que YA calcularon las fuentes únicas y
 * solo los acomoda — no vuelve a calcular ventas, costos ni existencias.
 *
 *  - VENTAS, COSTO y UTILIDAD DE VENTAS: `InventoryService.tiendaResumen`
 *    (cardex → `ventaDeSalida`), en pesos al T.C. del día de cada venta.
 *  - GASTOS: los `gasto` con `unidad_negocio = 'TIENDA'`, clasificados aquí:
 *      · COMPRA: pago de una compra (mercancía, envío, impuestos, otros).
 *        NO resta al resultado: ese dinero se volvió inventario y su costo
 *        (ya con envío e impuestos prorrateados) resta cuando se vende.
 *      · MERCANCIA_POR_REGISTRAR: refacción capturada como gasto sin compra.
 *        Tampoco resta: es mercancía que falta dar de alta como compra.
 *      · OPERACION: gasto propio de la tienda. SÍ resta.
 *  - RESULTADO en pesos = utilidad de ventas − gastos de operación. Un gasto
 *    en dólares se convierte con SU `tc_gasto` o, sin él, con el T.C. oficial
 *    de su fecha; si no hay ninguno NO se suma (jamás un USD sumado como MXN):
 *    el resultado queda vacío y un aviso dice por qué.
 */

export type ClaseGastoTienda =
  | 'COMPRA'
  | 'MERCANCIA_POR_REGISTRAR'
  | 'OPERACION';

export interface GastoTiendaFila {
  id: string;
  fecha_gasto: string;
  categoria: string;
  monto: number | string;
  moneda: string;
  tc_gasto: number | string | null;
  compra_id: string | null;
  compra_rol?: string | null;
  medio_pago?: string | null;
  conciliado?: boolean | null;
  notas?: string | null;
}

export interface VentasTiendaInsumo {
  ventas_mxn: number | null;
  costo_ventas_mxn: number | null;
  utilidad_mxn: number | null;
  ventas_usd: number | null;
  costo_ventas_usd: number | null;
  utilidad_usd: number | null;
  unidades_vendidas: number;
  productos_con_ventas: number;
  ventas_sin_utilidad: number;
}

export interface SumaPorMoneda {
  n: number;
  mxn: number;
  usd: number;
}

export interface BalanceTienda {
  ventas: {
    mxn: number | null;
    costo_mxn: number | null;
    utilidad_mxn: number | null;
    /** Respaldo: ventas sin T.C. (dólares, aparte; no entran al resultado). */
    usd: number | null;
    costo_usd: number | null;
    utilidad_usd: number | null;
    unidades: number;
    productos: number;
    sin_utilidad: number;
  };
  /** Gastos propios de la tienda: SÍ restan. */
  gastos_operacion: SumaPorMoneda & {
    /** Los dólares convertidos a pesos (null si alguno no tiene T.C.). */
    usd_en_mxn: number | null;
    sin_tc_n: number;
    /** mxn + usd_en_mxn; null si algún dólar no se pudo convertir. */
    total_mxn: number | null;
  };
  /** Pagos de compras: se volvieron inventario, NO restan. */
  compras_pagadas: SumaPorMoneda;
  /** Refacciones capturadas como gasto que faltan registrar como compra. */
  mercancia_por_registrar: SumaPorMoneda;
  /** Todo lo que salió por la tienda en el periodo (las tres clases). */
  pagado_total: SumaPorMoneda;
  resultado: {
    /** utilidad de ventas − gastos de operación, en pesos. */
    mxn: number | null;
    /** false = hay algo en dólares sin T.C. que no entró. */
    exacto: boolean;
  };
  avisos: string[];
}

const round2 = (n: number): number =>
  Math.round((n + Number.EPSILON) * 100) / 100;

function num(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

const fmt = (n: number): string =>
  round2(n).toLocaleString('es-MX', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

export function claseGastoTienda(g: {
  compra_id?: string | null;
  categoria?: string | null;
}): ClaseGastoTienda {
  if (g.compra_id != null) return 'COMPRA';
  if (g.categoria === 'REFACCION') return 'MERCANCIA_POR_REGISTRAR';
  return 'OPERACION';
}

function sumaVacia(): SumaPorMoneda {
  return { n: 0, mxn: 0, usd: 0 };
}

function sumar(s: SumaPorMoneda, g: GastoTiendaFila): void {
  const monto = num(g.monto) ?? 0;
  s.n += 1;
  if (g.moneda === 'USD') s.usd = round2(s.usd + monto);
  else s.mxn = round2(s.mxn + monto);
}

/**
 * Arma el balance. `tcOficialDe(fecha)` = T.C. oficial de ese día (o null):
 * solo se consulta para un gasto de operación en dólares SIN `tc_gasto`.
 */
export function armarBalanceTienda(e: {
  ventas: VentasTiendaInsumo;
  gastos: ReadonlyArray<GastoTiendaFila>;
  tcOficialDe: (fecha: string) => number | null;
}): BalanceTienda {
  const operacion = sumaVacia();
  const compras = sumaVacia();
  const porRegistrar = sumaVacia();
  const total = sumaVacia();
  let usdEnMxn = 0;
  let sinTc = 0;
  let usdSinTc = 0;

  for (const g of e.gastos) {
    sumar(total, g);
    const clase = claseGastoTienda(g);
    if (clase === 'COMPRA') {
      sumar(compras, g);
      continue;
    }
    if (clase === 'MERCANCIA_POR_REGISTRAR') {
      sumar(porRegistrar, g);
      continue;
    }
    sumar(operacion, g);
    if (g.moneda === 'USD') {
      const monto = num(g.monto) ?? 0;
      const tcPropio = num(g.tc_gasto);
      const tc =
        tcPropio != null && tcPropio > 0
          ? tcPropio
          : e.tcOficialDe(String(g.fecha_gasto).slice(0, 10));
      if (tc != null && tc > 0)
        usdEnMxn = round2(usdEnMxn + round2(monto * tc));
      else {
        sinTc += 1;
        usdSinTc = round2(usdSinTc + monto);
      }
    }
  }

  const gastosOperacionMxn =
    sinTc > 0 ? null : round2(operacion.mxn + usdEnMxn);
  const utilidadVentas = e.ventas.utilidad_mxn ?? 0;
  const resultadoMxn =
    gastosOperacionMxn == null
      ? null
      : round2(utilidadVentas - gastosOperacionMxn);

  const avisos: string[] = [];
  if (sinTc > 0) {
    avisos.push(
      `${sinTc === 1 ? 'Hay 1 gasto' : `Hay ${sinTc} gastos`} en dólares sin tipo de cambio ($${fmt(usdSinTc)} USD): no se ${sinTc === 1 ? 'puede' : 'pueden'} pasar a pesos y el resultado queda vacío. Ponle el tipo de cambio al gasto.`,
    );
  }
  const utilidadUsd = e.ventas.utilidad_usd;
  if (utilidadUsd != null && utilidadUsd !== 0) {
    avisos.push(
      `Hay $${fmt(utilidadUsd)} USD de utilidad de ventas sin tipo de cambio: van aparte, no entran al resultado en pesos.`,
    );
  }
  if (e.ventas.ventas_sin_utilidad > 0) {
    avisos.push(
      `${e.ventas.ventas_sin_utilidad === 1 ? 'Hay 1 venta' : `Hay ${e.ventas.ventas_sin_utilidad} ventas`} en pesos sobre un costo en dólares sin tipo de cambio: su utilidad no se pudo calcular y no está sumada.`,
    );
  }
  if (porRegistrar.n > 0) {
    avisos.push(
      `${porRegistrar.n === 1 ? 'Hay 1 refacción capturada' : `Hay ${porRegistrar.n} refacciones capturadas`} como gasto que falta registrar como compra para que entre al inventario.`,
    );
  }

  const exacto =
    sinTc === 0 &&
    (utilidadUsd == null || utilidadUsd === 0) &&
    e.ventas.ventas_sin_utilidad === 0;

  return {
    ventas: {
      mxn: e.ventas.ventas_mxn,
      costo_mxn: e.ventas.costo_ventas_mxn,
      utilidad_mxn: e.ventas.utilidad_mxn,
      usd: e.ventas.ventas_usd,
      costo_usd: e.ventas.costo_ventas_usd,
      utilidad_usd: e.ventas.utilidad_usd,
      unidades: e.ventas.unidades_vendidas,
      productos: e.ventas.productos_con_ventas,
      sin_utilidad: e.ventas.ventas_sin_utilidad,
    },
    gastos_operacion: {
      ...operacion,
      usd_en_mxn: sinTc > 0 ? null : usdEnMxn,
      sin_tc_n: sinTc,
      total_mxn: gastosOperacionMxn,
    },
    compras_pagadas: compras,
    mercancia_por_registrar: porRegistrar,
    pagado_total: total,
    resultado: { mxn: resultadoMxn, exacto },
    avisos,
  };
}
