import { BadRequestException, Injectable } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import {
  PyservicesService,
  type LibroVista,
  type TablaHojaPayload,
  type TablaXlsxPayload,
} from '../pyservices/pyservices.service';
import { InventoryService } from './inventory.service';
import {
  armarBalanceTienda,
  claseGastoTienda,
  type ClaseGastoTienda,
  type GastoTiendaFila,
  type SumaPorMoneda,
} from './tienda-balance.util';
import {
  COLUMNA_UNIDAD_NEGOCIO,
  NOMBRE_TIENDA,
  UNIDAD_TIENDA,
} from '../../common/unidad-negocio.util';
import { diaDDMMAAAA } from '../../common/fecha-cancun.util';
import { etiquetaCategoriaGasto } from '../../common/categoria-gasto.util';
import { etiquetaMedioPago } from '../../common/medio-pago.util';

/**
 * BALANCE DE LA TIENDA «AIR SHOP» (10-dic-2026, API 0.0.159, invariante 153).
 *
 * La tienda es otro negocio: aquí viven SUS números (`GET
 * inventory/tienda/balance`, `…/ventas`, `…/balance.xlsx`). No calcula
 * ventas, costos ni existencias: las pide a `InventoryService`
 * (`tiendaResumen`, `resumenTiendita`); solo lee los gastos de la unidad
 * TIENDA y los cargos de bodega, y los acomoda con `armarBalanceTienda`.
 *
 * VENTA = el cargo de bodega a un avión (gasto medio BODEGA ligado a una
 * salida del cardex). Ese gasto es de VuelaTour (costo del avión): aquí
 * solo se LEE como el ingreso de la tienda. Nadie lo escribe dos veces.
 */

/** Fila de la lista de ventas: un cargo de bodega a un avión. */
export interface VentaTiendaFila {
  gasto_id: string;
  fecha: string;
  aeronave_id: string | null;
  matricula: string | null;
  movimiento_id: string | null;
  item_id: string | null;
  producto: string | null;
  numero_parte: string | null;
  /** Cantidad de la salida completa (si se repartió, es la de todos). */
  cantidad: number | null;
  /** Entre cuántos aviones se repartió esa salida (1 = un solo avión). */
  repartido_entre: number;
  monto: number;
  moneda: string;
  /**
   * T.C. del cargo: el del gasto o, si no lo trae (las salidas del
   * 1-sep-2026), el del día de la venta sellado en la salida del cardex —
   * el mismo con el que el cardex calcula la utilidad.
   */
  tc: number | null;
  /** El monto en pesos (USD × su T.C.); null si es USD sin T.C. */
  monto_mxn: number | null;
}

export interface GastoTiendaLista extends GastoTiendaFila {
  clase: ClaseGastoTienda;
  proveedor: string | null;
}

const PAGINA = 1000;
const TROZO_IN = 150;
const FECHA_MIN = '0001-01-01';
const FECHA_MAX = '9999-12-31';
const XLSX_FILENAME = 'balance-air-shop.xlsx';

const round2 = (n: number): number =>
  Math.round((n + Number.EPSILON) * 100) / 100;

function num(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

const ETIQUETA_CLASE: Record<ClaseGastoTienda, string> = {
  COMPRA: 'Pago de compra',
  MERCANCIA_POR_REGISTRAR: 'Mercancía por registrar',
  OPERACION: 'Gasto de la tienda',
};

@Injectable()
export class TiendaBalanceService {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly inventory: InventoryService,
    private readonly pyservices: PyservicesService,
  ) {}

  private validarPeriodo(q: { desde?: string; hasta?: string }): void {
    if (q.desde && q.hasta && q.desde > q.hasta) {
      throw new BadRequestException(
        'El periodo está al revés: «desde» es posterior a «hasta».',
      );
    }
  }

  /** Lee todas las páginas (PostgREST corta en 1000 filas sin avisar). */
  private async todas<T>(
    pagina: (
      desde: number,
      hasta: number,
    ) => PromiseLike<{
      data: unknown[] | null;
      error: { message: string } | null;
    }>,
  ): Promise<T[]> {
    const todo: T[] = [];
    for (let i = 0; ; i += PAGINA) {
      const { data, error } = await pagina(i, i + PAGINA - 1);
      if (error) throw new Error(error.message);
      const filas = (data ?? []) as T[];
      todo.push(...filas);
      if (filas.length < PAGINA) break;
    }
    return todo;
  }

  /** Gastos de la unidad TIENDA del periodo (eje `fecha_gasto`). */
  private async gastosDeTienda(q: {
    desde?: string;
    hasta?: string;
  }): Promise<GastoTiendaLista[]> {
    type Proveedor = { nombre?: string | null };
    const filas = await this.todas<
      GastoTiendaFila & { proveedor?: Proveedor | Proveedor[] | null }
    >((a, b) => {
      let c = this.supabase.service
        .from('gasto')
        .select(
          'id, fecha_gasto, categoria, monto, moneda, tc_gasto, compra_id, compra_rol, medio_pago, conciliado, notas, proveedor:proveedor_id(nombre)',
        )
        .eq(COLUMNA_UNIDAD_NEGOCIO, UNIDAD_TIENDA);
      if (q.desde) c = c.gte('fecha_gasto', q.desde);
      if (q.hasta) c = c.lte('fecha_gasto', q.hasta);
      return c
        .order('fecha_gasto', { ascending: false })
        .order('id', { ascending: true })
        .range(a, b);
    });
    return filas.map((g) => {
      // PostgREST devuelve el embebido como objeto (o arreglo de uno).
      const prov: Proveedor | null | undefined = Array.isArray(g.proveedor)
        ? g.proveedor[0]
        : g.proveedor;
      return {
        id: g.id,
        fecha_gasto: String(g.fecha_gasto).slice(0, 10),
        categoria: g.categoria,
        monto: num(g.monto) ?? 0,
        moneda: g.moneda,
        tc_gasto: num(g.tc_gasto),
        compra_id: g.compra_id ?? null,
        compra_rol: g.compra_rol ?? null,
        medio_pago: g.medio_pago ?? null,
        conciliado: g.conciliado ?? null,
        notas: g.notas ?? null,
        clase: claseGastoTienda(g),
        proveedor: prov?.nombre ?? null,
      };
    });
  }

  /** `id in (...)` por trozos (una URL de PostgREST no aguanta cientos). */
  private async porIds<T>(
    tabla: string,
    columnas: string,
    ids: string[],
  ): Promise<T[]> {
    const unicos = [...new Set(ids)];
    const todo: T[] = [];
    for (let i = 0; i < unicos.length; i += TROZO_IN) {
      const { data, error } = await this.supabase.service
        .from(tabla)
        .select(columnas)
        .in('id', unicos.slice(i, i + TROZO_IN));
      if (error) throw new Error(error.message);
      todo.push(...((data ?? []) as T[]));
    }
    return todo;
  }

  /**
   * LAS VENTAS DE LA TIENDA = los cargos de bodega a los aviones del
   * periodo. Consultas planas (sin embebidos anidados): los gastos, sus
   * salidas del cardex, los productos y las matrículas.
   */
  async ventas(q: { desde?: string; hasta?: string } = {}): Promise<{
    nombre: string;
    periodo: { desde: string | null; hasta: string | null } | null;
    ventas: VentaTiendaFila[];
    totales: SumaPorMoneda & { mxn_total: number | null; sin_tc_n: number };
  }> {
    this.validarPeriodo(q);
    const gastos = await this.todas<{
      id: string;
      fecha_gasto: string;
      monto: number | string;
      moneda: string;
      tc_gasto: number | string | null;
      aeronave_id: string | null;
      inventario_movimiento_id: string | null;
    }>((a, b) => {
      let c = this.supabase.service
        .from('gasto')
        .select(
          'id, fecha_gasto, monto, moneda, tc_gasto, aeronave_id, inventario_movimiento_id',
        )
        .eq('medio_pago', 'BODEGA')
        .not('inventario_movimiento_id', 'is', null);
      if (q.desde) c = c.gte('fecha_gasto', q.desde);
      if (q.hasta) c = c.lte('fecha_gasto', q.hasta);
      return c
        .order('fecha_gasto', { ascending: false })
        .order('id', { ascending: true })
        .range(a, b);
    });
    const movs = await this.porIds<{
      id: string;
      item_id: string;
      cantidad: number | string | null;
      tc_usd_mxn: number | string | null;
    }>(
      'inventario_movimiento',
      'id, item_id, cantidad, tc_usd_mxn',
      gastos
        .map((g) => g.inventario_movimiento_id)
        .filter((x): x is string => x != null),
    );
    const [items, aviones] = await Promise.all([
      this.porIds<{ id: string; nombre: string; numero_parte: string | null }>(
        'inventario_item',
        'id, nombre, numero_parte',
        movs.map((m) => m.item_id),
      ),
      this.porIds<{ id: string; matricula: string }>(
        'aeronave',
        'id, matricula',
        gastos.map((g) => g.aeronave_id).filter((x): x is string => x != null),
      ),
    ]);
    const movPorId = new Map(movs.map((m) => [m.id, m]));
    const itemPorId = new Map(items.map((i) => [i.id, i]));
    const matriculaPorId = new Map(aviones.map((a) => [a.id, a.matricula]));
    const cargosPorMov = new Map<string, number>();
    for (const g of gastos) {
      const k = g.inventario_movimiento_id;
      if (k) cargosPorMov.set(k, (cargosPorMov.get(k) ?? 0) + 1);
    }

    const totales = { n: 0, mxn: 0, usd: 0 };
    let usdEnMxn = 0;
    let sinTc = 0;
    const ventas: VentaTiendaFila[] = gastos.map((g) => {
      const monto = num(g.monto) ?? 0;
      const mov = g.inventario_movimiento_id
        ? movPorId.get(g.inventario_movimiento_id)
        : undefined;
      // El T.C. del gasto o, sin él, el del día de la venta que selló la
      // salida del cardex (invariante 8): un solo T.C. por venta.
      const tcGasto = num(g.tc_gasto);
      const tcSalida = mov ? num(mov.tc_usd_mxn) : null;
      const tc =
        tcGasto != null && tcGasto > 0
          ? tcGasto
          : tcSalida != null && tcSalida > 0
            ? tcSalida
            : null;
      const esUsd = g.moneda === 'USD';
      const montoMxn = !esUsd ? monto : tc != null ? round2(monto * tc) : null;
      totales.n += 1;
      if (esUsd) {
        totales.usd = round2(totales.usd + monto);
        if (montoMxn != null) usdEnMxn = round2(usdEnMxn + montoMxn);
        else sinTc += 1;
      } else totales.mxn = round2(totales.mxn + monto);
      const item = mov ? itemPorId.get(mov.item_id) : undefined;
      return {
        gasto_id: g.id,
        fecha: String(g.fecha_gasto).slice(0, 10),
        aeronave_id: g.aeronave_id,
        matricula: g.aeronave_id
          ? (matriculaPorId.get(g.aeronave_id) ?? null)
          : null,
        movimiento_id: g.inventario_movimiento_id,
        item_id: mov?.item_id ?? null,
        producto: item?.nombre ?? null,
        numero_parte: item?.numero_parte ?? null,
        cantidad: mov ? num(mov.cantidad) : null,
        repartido_entre: g.inventario_movimiento_id
          ? (cargosPorMov.get(g.inventario_movimiento_id) ?? 1)
          : 1,
        monto,
        moneda: g.moneda,
        tc,
        monto_mxn: montoMxn,
      };
    });
    return {
      nombre: NOMBRE_TIENDA,
      periodo:
        q.desde || q.hasta
          ? { desde: q.desde ?? null, hasta: q.hasta ?? null }
          : null,
      ventas,
      totales: {
        ...totales,
        // Todo en pesos (los dólares a SU T.C.); null si alguno no tiene.
        mxn_total: sinTc > 0 ? null : round2(totales.mxn + usdEnMxn),
        sin_tc_n: sinTc,
      },
    };
  }

  /** El balance de la tienda del periodo (sin fechas = todo el historial). */
  async balance(q: { desde?: string; hasta?: string } = {}) {
    // `_detalle` es solo para el Excel: la pantalla pide sus listas aparte.
    const { _detalle: _sinUso, ...publico } = await this.armar(q);
    void _sinUso;
    return publico;
  }

  private async armar(q: { desde?: string; hasta?: string } = {}) {
    this.validarPeriodo(q);
    const [resumen, hoja, gastos, ventas] = await Promise.all([
      this.inventory.tiendaResumen(q),
      this.inventory.resumenTiendita(
        q.desde ?? FECHA_MIN,
        q.hasta ?? FECHA_MAX,
      ),
      this.gastosDeTienda(q),
      this.ventas(q),
    ]);
    // T.C. oficial SOLO de los días con un gasto de operación en dólares
    // sin T.C. propio (lo normal: ninguno).
    const fechasSinTc = [
      ...new Set(
        gastos
          .filter(
            (g) =>
              g.clase === 'OPERACION' &&
              g.moneda === 'USD' &&
              !((num(g.tc_gasto) ?? 0) > 0),
          )
          .map((g) => g.fecha_gasto),
      ),
    ];
    const tcPorFecha = new Map<string, number | null>();
    for (const f of fechasSinTc) {
      tcPorFecha.set(f, (await this.inventory.tcOficialDe(f))?.tc ?? null);
    }
    const cuerpo = armarBalanceTienda({
      ventas: {
        ventas_mxn: resumen.ventas_mxn,
        costo_ventas_mxn: resumen.costo_ventas_mxn,
        utilidad_mxn: resumen.utilidad_mxn,
        ventas_usd: resumen.ventas_usd,
        costo_ventas_usd: resumen.costo_ventas_usd,
        utilidad_usd: resumen.utilidad_usd,
        unidades_vendidas: resumen.unidades_vendidas,
        productos_con_ventas: resumen.productos_con_ventas,
        ventas_sin_utilidad: resumen.ventas_sin_utilidad,
      },
      gastos,
      tcOficialDe: (fecha) => tcPorFecha.get(fecha) ?? null,
    });
    return {
      nombre: NOMBRE_TIENDA,
      periodo: resumen.periodo,
      margen_venta_pct: resumen.margen_venta_pct,
      ...cuerpo,
      // Lo que los aviones de VuelaTour le compraron a la tienda (los
      // cargos de bodega, en su moneda): es lo que VuelaTour le debe.
      cargos_a_aviones: ventas.totales,
      inventario: {
        productos: hoja.filas.length,
        piezas: hoja.total_piezas,
        valor_mxn: hoja.total_valor_mxn,
        // Dólares SIN T.C., aparte (null si no hay).
        valor_usd_sin_tc: hoja.total_valor_usd ? hoja.total_valor_usd : null,
        tc_hoy: hoja.tc_hoy ?? null,
      },
      // Para el Excel.
      _detalle: { gastos, ventas: ventas.ventas, hoja },
    };
  }

  /** El balance de la tienda en Excel: resumen, ventas, gastos, inventario. */
  async balanceXlsx(
    q: { desde?: string; hasta?: string } = {},
  ): Promise<{ buffer: Buffer; filename: string }> {
    const buffer = await this.pyservices.generateTablaXlsx(
      await this.payloadLibro(q),
    );
    return { buffer, filename: XLSX_FILENAME };
  }

  /**
   * El MISMO libro del Excel como JSON para verlo EN PANTALLA (11-dic-2026,
   * invariante 154; pedido: «en la tienda, en el balance, falta la vista
   * como en excel como se ve en los otros balances»). El payload es el de
   * `balanceXlsx` (`payloadLibro`, UNA sola armadura): pantalla y descarga
   * no pueden traer números distintos. El API solo TRANSPORTA el libro.
   */
  async balanceLibro(q: { desde?: string; hasta?: string } = {}): Promise<{
    libro: LibroVista;
    desde: string | null;
    hasta: string | null;
    archivo: string;
  }> {
    const libro = await this.pyservices.generateTablaLibro({
      ...(await this.payloadLibro(q)),
      archivo: XLSX_FILENAME,
      generado: new Date().toISOString(),
    });
    return {
      libro,
      desde: q.desde ?? null,
      hasta: q.hasta ?? null,
      archivo: XLSX_FILENAME,
    };
  }

  /**
   * Las cuatro hojas del libro de la tienda (Resumen, Ventas, Gastos,
   * Inventario) con los números de `armar`. La comparten el .xlsx y la vista
   * en pantalla: lo que se ve es lo que se descarga.
   */
  private async payloadLibro(
    q: { desde?: string; hasta?: string } = {},
  ): Promise<TablaXlsxPayload> {
    const b = await this.armar(q);
    const { gastos, ventas, hoja } = b._detalle;
    const periodoTxt = b.periodo
      ? `${b.periodo.desde ? `del ${diaDDMMAAAA(b.periodo.desde)}` : 'desde el inicio'} ${b.periodo.hasta ? `al ${diaDDMMAAAA(b.periodo.hasta)}` : 'a hoy'}`
      : 'Todo el historial';
    const resumen: TablaHojaPayload = {
      titulo: 'Resumen',
      subtitulo: `${NOMBRE_TIENDA} · ${periodoTxt}`,
      columnas: [
        { label: 'Concepto' },
        { label: 'MXN', tipo: 'money' },
        { label: 'USD (aparte)', tipo: 'money' },
      ],
      filas: [
        ['(+) Ventas a los aviones', b.ventas.mxn, b.ventas.usd],
        ['(−) Costo de lo vendido', b.ventas.costo_mxn, b.ventas.costo_usd],
        [
          '(=) Utilidad de ventas',
          b.ventas.utilidad_mxn,
          b.ventas.utilidad_usd,
        ],
        [
          '(−) Gastos de la tienda',
          b.gastos_operacion.total_mxn,
          b.gastos_operacion.usd || null,
        ],
        ['(=) RESULTADO', b.resultado.mxn, null],
        ['', null, null],
        [
          'Pagos de compras (se volvieron inventario; no restan)',
          b.compras_pagadas.mxn || null,
          b.compras_pagadas.usd || null,
        ],
        [
          'Mercancía por registrar como compra (no resta)',
          b.mercancia_por_registrar.mxn || null,
          b.mercancia_por_registrar.usd || null,
        ],
        [
          'Inventario a costo, hoy',
          b.inventario.valor_mxn,
          b.inventario.valor_usd_sin_tc,
        ],
        ...b.avisos.map((a) => [`Aviso: ${a}`, null, null]),
      ],
    };
    const hojaVentas: TablaHojaPayload = {
      titulo: 'Ventas',
      subtitulo: 'Lo que la tienda le cargó a cada avión',
      columnas: [
        { label: 'Fecha' },
        { label: 'Avión' },
        { label: 'Producto' },
        { label: 'No. de parte' },
        { label: 'Cantidad', tipo: 'numero' },
        { label: 'Monto', tipo: 'money' },
        { label: 'Moneda' },
        { label: 'En pesos', tipo: 'money' },
      ],
      filas: ventas.map((v) => [
        diaDDMMAAAA(v.fecha),
        v.matricula ?? '',
        v.producto ?? '',
        v.numero_parte ?? '',
        v.repartido_entre > 1 ? null : v.cantidad,
        v.monto,
        v.moneda,
        v.monto_mxn,
      ]),
    };
    const hojaGastos: TablaHojaPayload = {
      titulo: 'Gastos',
      subtitulo: 'Lo que salió por la tienda',
      columnas: [
        { label: 'Fecha' },
        { label: 'Tipo' },
        { label: 'Categoría' },
        { label: 'Proveedor' },
        { label: 'Concepto' },
        { label: 'Forma de pago' },
        { label: 'Monto', tipo: 'money' },
        { label: 'Moneda' },
        { label: 'Banco' },
      ],
      filas: gastos.map((g) => [
        diaDDMMAAAA(g.fecha_gasto),
        ETIQUETA_CLASE[g.clase],
        etiquetaCategoriaGasto(g.categoria),
        g.proveedor ?? '',
        (g.notas ?? '').split('\n')[0].trim(),
        etiquetaMedioPago(g.medio_pago) ?? '',
        num(g.monto) ?? 0,
        g.moneda,
        g.conciliado ? 'Conciliado' : 'Sin conciliar',
      ]),
    };
    const hojaInventario: TablaHojaPayload = {
      titulo: 'Inventario',
      subtitulo: 'Existencia de hoy y movimiento del periodo',
      columnas: [
        { label: 'Producto' },
        { label: 'Existencia', tipo: 'numero' },
        { label: 'Costo unitario MXN', tipo: 'money' },
        { label: 'Valor a costo MXN', tipo: 'money' },
        { label: 'Comprado MXN', tipo: 'money' },
        { label: 'Vendido MXN', tipo: 'money' },
        { label: 'Utilidad MXN', tipo: 'money' },
      ],
      filas: hoja.filas.map((f) => [
        f.nombre,
        f.existencia,
        f.costo_unitario_mxn,
        f.valor_costo_mxn,
        f.compradas_costo_mxn,
        f.vendido_mxn,
        f.utilidad_mxn,
      ]),
      totales: [
        'TOTALES',
        hoja.total_piezas,
        null,
        hoja.total_valor_mxn,
        hoja.total_compras_mxn,
        hoja.total_vendido_mxn,
        hoja.total_utilidad_mxn,
      ],
    };
    return {
      titulo: `Balance ${NOMBRE_TIENDA}`,
      subtitulo: periodoTxt,
      columnas: resumen.columnas,
      filas: [],
      hojas: [resumen, hojaVentas, hojaGastos, hojaInventario],
    };
  }
}
