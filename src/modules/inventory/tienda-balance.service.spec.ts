jest.mock('../pyservices/pyservices.service', () => ({
  PyservicesService: class {},
}));
jest.mock('./inventory.service', () => ({ InventoryService: class {} }));

import { BadRequestException } from '@nestjs/common';
import { TiendaBalanceService } from './tienda-balance.service';
import type { SupabaseService } from '../supabase/supabase.service';
import type { InventoryService } from './inventory.service';
import type { PyservicesService } from '../pyservices/pyservices.service';

/**
 * BALANCE DE LA TIENDA «AIR SHOP» (10-dic-2026, API 0.0.159, invariante
 * 153): el servicio NO calcula ventas, costos ni existencias (las pide a
 * `InventoryService`); aquí se congela lo que sí hace: qué gastos lee
 * (unidad TIENDA) y cuáles toma como VENTAS (cargos de bodega, que son de
 * VuelaTour), cómo suma por moneda sin mezclar dólares con pesos y cómo arma
 * la respuesta y el Excel.
 */
type Filtro = { metodo: string; args: unknown[] };
type Consulta = { tabla: string; filtros: Filtro[] };

interface Mundo {
  gastosTienda?: Record<string, unknown>[];
  cargosBodega?: Record<string, unknown>[];
  movimientos?: Record<string, unknown>[];
  items?: Record<string, unknown>[];
  aviones?: Record<string, unknown>[];
}

/** Libro JSON de pyservices: el API solo lo TRANSPORTA (no lee una celda). */
const LIBRO_FALSO = {
  version: 1,
  titulo: 'Balance Air Shop',
  archivo: 'balance-air-shop.xlsx',
  generado: '2026-12-11T15:00:00.000Z',
  ancho_columna_default: 8.43,
  alto_fila_default: 15,
  estilos: [],
  hojas: [],
};

function armar(mundo: Mundo = {}) {
  const consultas: Consulta[] = [];
  const supabase = {
    service: {
      from: (tabla: string) => {
        const c: Consulta = { tabla, filtros: [] };
        consultas.push(c);
        const q: Record<string, unknown> = {};
        for (const m of [
          'select',
          'eq',
          'not',
          'in',
          'gte',
          'lte',
          'order',
          'range',
        ]) {
          q[m] = (...args: unknown[]) => {
            c.filtros.push({ metodo: m, args });
            return q;
          };
        }
        q.then = (resolve: (v: unknown) => unknown) => {
          const tiene = (metodo: string, col: string, valor?: unknown) =>
            c.filtros.some(
              (f) =>
                f.metodo === metodo &&
                f.args[0] === col &&
                (valor === undefined || f.args[1] === valor),
            );
          let data: Record<string, unknown>[] = [];
          if (tabla === 'gasto') {
            data = tiene('eq', 'unidad_negocio', 'TIENDA')
              ? (mundo.gastosTienda ?? [])
              : tiene('eq', 'medio_pago', 'BODEGA')
                ? (mundo.cargosBodega ?? [])
                : [];
          } else if (tabla === 'inventario_movimiento') {
            data = mundo.movimientos ?? [];
          } else if (tabla === 'inventario_item') {
            data = mundo.items ?? [];
          } else if (tabla === 'aeronave') {
            data = mundo.aviones ?? [];
          }
          return Promise.resolve({ data, error: null }).then(resolve);
        };
        return q;
      },
    },
  } as unknown as SupabaseService;

  const resumen = {
    periodo: null as { desde: string | null; hasta: string | null } | null,
    margen_venta_pct: 25,
    ventas_mxn: 10000,
    costo_ventas_mxn: 8000,
    utilidad_mxn: 2000,
    ventas_usd: null as number | null,
    costo_ventas_usd: null as number | null,
    utilidad_usd: null as number | null,
    unidades_vendidas: 12,
    productos_con_ventas: 3,
    ventas_sin_utilidad: 0,
  };
  const hoja = {
    filas: [
      {
        nombre: 'Aceite 15W-50',
        existencia: 30,
        costo_unitario_mxn: 375.55,
        valor_costo_mxn: 11266.5,
        compradas_costo_mxn: 0,
        vendido_mxn: 10000,
        utilidad_mxn: 2000,
      },
    ],
    total_piezas: 30,
    total_valor_mxn: 11266.5,
    total_valor_usd: 0,
    total_compras_mxn: 0,
    total_vendido_mxn: 10000,
    total_utilidad_mxn: 2000,
    tc_hoy: 18.4,
  };
  const inventory = {
    tiendaResumen: jest.fn().mockResolvedValue(resumen),
    resumenTiendita: jest.fn().mockResolvedValue(hoja),
    tcOficialDe: jest.fn().mockResolvedValue({ tc: 18 }),
  };
  const pyservices = {
    generateTablaXlsx: jest.fn().mockResolvedValue(Buffer.from('xlsx')),
    generateTablaLibro: jest.fn().mockResolvedValue(LIBRO_FALSO),
  };
  const service = new TiendaBalanceService(
    supabase,
    inventory as unknown as InventoryService,
    pyservices as unknown as PyservicesService,
  );
  return { service, consultas, inventory, pyservices, resumen, hoja };
}

const CARGOS = [
  {
    id: 'g-1',
    fecha_gasto: '2026-11-26',
    monto: '1000.00',
    moneda: 'MXN',
    tc_gasto: '18.5',
    aeronave_id: 'a-1',
    inventario_movimiento_id: 'm-1',
  },
  {
    id: 'g-2',
    fecha_gasto: '2026-11-20',
    monto: '100.00',
    moneda: 'USD',
    tc_gasto: '18.5',
    aeronave_id: 'a-2',
    inventario_movimiento_id: 'm-2',
  },
  // Una salida «para varias matrículas»: un cargo por avión, Σ exacta.
  {
    id: 'g-3',
    fecha_gasto: '2026-11-10',
    monto: '50.01',
    moneda: 'MXN',
    tc_gasto: null,
    aeronave_id: 'a-1',
    inventario_movimiento_id: 'm-3',
  },
  {
    id: 'g-4',
    fecha_gasto: '2026-11-10',
    monto: '50.00',
    moneda: 'MXN',
    tc_gasto: null,
    aeronave_id: 'a-2',
    inventario_movimiento_id: 'm-3',
  },
];
const MOVS = [
  { id: 'm-1', item_id: 'i-1', cantidad: '4' },
  { id: 'm-2', item_id: 'i-2', cantidad: 1 },
  { id: 'm-3', item_id: 'i-1', cantidad: 2 },
];
const ITEMS = [
  { id: 'i-1', nombre: 'Aceite 15W-50', numero_parte: 'AS15W50' },
  { id: 'i-2', nombre: 'Filtro', numero_parte: 'CH48110' },
];
const AVIONES = [
  { id: 'a-1', matricula: 'XA-VGV' },
  { id: 'a-2', matricula: 'N4142R' },
];

describe('TiendaBalanceService.ventas — los cargos de bodega a los aviones', () => {
  it('lee SOLO cargos de bodega ligados a una salida y NO filtra por unidad (son de VuelaTour)', async () => {
    const { service, consultas } = armar({ cargosBodega: CARGOS });
    await service.ventas({ desde: '2026-11-01', hasta: '2026-11-30' });
    const q = consultas.find((c) => c.tabla === 'gasto')!;
    const tiene = (m: string, ...args: unknown[]) =>
      q.filtros.some(
        (f) => f.metodo === m && args.every((a, i) => f.args[i] === a),
      );
    expect(tiene('eq', 'medio_pago', 'BODEGA')).toBe(true);
    expect(tiene('not', 'inventario_movimiento_id', 'is', null)).toBe(true);
    expect(tiene('gte', 'fecha_gasto', '2026-11-01')).toBe(true);
    expect(tiene('lte', 'fecha_gasto', '2026-11-30')).toBe(true);
    expect(q.filtros.some((f) => f.args[0] === 'unidad_negocio')).toBe(false);
  });

  it('cada moneda en su suma y el total en pesos con el T.C. de cada cargo', async () => {
    const { service } = armar({
      cargosBodega: CARGOS,
      movimientos: MOVS,
      items: ITEMS,
      aviones: AVIONES,
    });
    const r = await service.ventas();
    expect(r.nombre).toBe('Air Shop');
    expect(r.periodo).toBeNull();
    expect(r.totales).toEqual({
      n: 4,
      mxn: 1100.01,
      usd: 100,
      // 1,100.01 + 100 × 18.5
      mxn_total: 2950.01,
      sin_tc_n: 0,
    });
    expect(r.ventas[0]).toEqual({
      gasto_id: 'g-1',
      fecha: '2026-11-26',
      aeronave_id: 'a-1',
      matricula: 'XA-VGV',
      movimiento_id: 'm-1',
      item_id: 'i-1',
      producto: 'Aceite 15W-50',
      numero_parte: 'AS15W50',
      cantidad: 4,
      repartido_entre: 1,
      monto: 1000,
      moneda: 'MXN',
      tc: 18.5,
      monto_mxn: 1000,
    });
    expect(r.ventas[1]).toMatchObject({
      matricula: 'N4142R',
      producto: 'Filtro',
      moneda: 'USD',
      monto: 100,
      monto_mxn: 1850,
    });
    // La salida repartida: dos cargos de la MISMA salida.
    expect(r.ventas[2]).toMatchObject({ repartido_entre: 2, monto: 50.01 });
    expect(r.ventas[3]).toMatchObject({ repartido_entre: 2, monto: 50 });
  });

  it('un cargo en dólares sin T.C. propio usa el del día de la venta sellado en la salida (las 10 del 1-sep-2026)', async () => {
    const { service } = armar({
      cargosBodega: [
        { ...CARGOS[1], tc_gasto: null, inventario_movimiento_id: 'm-9' },
      ],
      movimientos: [
        { id: 'm-9', item_id: 'i-2', cantidad: 1, tc_usd_mxn: '17.0077' },
      ],
      items: ITEMS,
    });
    const r = await service.ventas();
    expect(r.ventas[0]).toMatchObject({
      moneda: 'USD',
      monto: 100,
      tc: 17.0077,
      monto_mxn: 1700.77,
    });
    expect(r.totales).toEqual({
      n: 1,
      mxn: 0,
      usd: 100,
      mxn_total: 1700.77,
      sin_tc_n: 0,
    });
  });

  it('un cargo en dólares SIN T.C. jamás se suma como pesos: total en pesos vacío', async () => {
    const { service } = armar({
      cargosBodega: [
        CARGOS[0],
        { ...CARGOS[1], tc_gasto: null },
        { ...CARGOS[1], id: 'g-5', tc_gasto: 0 },
      ],
    });
    const r = await service.ventas();
    expect(r.totales).toEqual({
      n: 3,
      mxn: 1000,
      usd: 200,
      mxn_total: null,
      sin_tc_n: 2,
    });
    expect(r.ventas[1].monto_mxn).toBeNull();
    expect(r.ventas[2].monto_mxn).toBeNull();
  });

  it('periodo al revés ⇒ 400 sin leer nada', async () => {
    const { service, consultas } = armar();
    await expect(
      service.ventas({ desde: '2026-12-01', hasta: '2026-11-01' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(consultas).toHaveLength(0);
  });
});

describe('TiendaBalanceService.balance — el resultado de la tienda', () => {
  const GASTOS = [
    // Pago de una compra: se volvió inventario, NO resta.
    {
      id: 't-1',
      fecha_gasto: '2026-11-05',
      categoria: 'REFACCION',
      monto: '289.44',
      moneda: 'USD',
      tc_gasto: null,
      compra_id: 'c-22',
      compra_rol: 'MERCANCIA',
      medio_pago: 'TRANSFERENCIA',
      conciliado: true,
      notas: 'Compra #22',
      proveedor: { nombre: 'Aircraft Spruce' },
    },
    // Refacción suelta sin compra: mercancía por registrar, NO resta.
    {
      id: 't-2',
      fecha_gasto: '2026-11-08',
      categoria: 'REFACCION',
      monto: '2200.00',
      moneda: 'MXN',
      tc_gasto: null,
      compra_id: null,
      medio_pago: 'TARJETA_CORP',
      conciliado: false,
      notas: null,
      proveedor: null,
    },
    // Gastos propios de la tienda: SÍ restan.
    {
      id: 't-3',
      fecha_gasto: '2026-11-12',
      categoria: 'PAQUETERIA',
      monto: '503.75',
      moneda: 'MXN',
      tc_gasto: null,
      compra_id: null,
      medio_pago: 'TRANSFERENCIA',
      conciliado: false,
      notas: 'Envío DHL\nsegunda línea',
      proveedor: [{ nombre: 'DHL' }],
    },
    {
      id: 't-4',
      fecha_gasto: '2026-11-15',
      categoria: 'SERVICIOS',
      monto: '10.00',
      moneda: 'USD',
      tc_gasto: '19.5',
      compra_id: null,
      medio_pago: 'TARJETA_CORP',
      conciliado: true,
      notas: null,
      proveedor: null,
    },
  ];

  it('lee los gastos de la unidad TIENDA y arma el resultado = utilidad de ventas − gastos propios', async () => {
    const { service, consultas, inventory } = armar({
      gastosTienda: GASTOS,
      cargosBodega: CARGOS,
      movimientos: MOVS,
      items: ITEMS,
      aviones: AVIONES,
    });
    const b = await service.balance({});
    const qTienda = consultas.find(
      (c) =>
        c.tabla === 'gasto' &&
        c.filtros.some(
          (f) => f.args[0] === 'unidad_negocio' && f.args[1] === 'TIENDA',
        ),
    );
    expect(qTienda).toBeDefined();

    expect(b.nombre).toBe('Air Shop');
    expect(b.margen_venta_pct).toBe(25);
    expect(b.ventas).toMatchObject({
      mxn: 10000,
      costo_mxn: 8000,
      utilidad_mxn: 2000,
      unidades: 12,
      productos: 3,
    });
    // 503.75 MXN + 10 USD × 19.5 (el T.C. del gasto) = 698.75
    expect(b.gastos_operacion).toEqual({
      n: 2,
      mxn: 503.75,
      usd: 10,
      usd_en_mxn: 195,
      sin_tc_n: 0,
      total_mxn: 698.75,
    });
    expect(b.compras_pagadas).toEqual({ n: 1, mxn: 0, usd: 289.44 });
    expect(b.mercancia_por_registrar).toEqual({ n: 1, mxn: 2200, usd: 0 });
    expect(b.pagado_total).toEqual({ n: 4, mxn: 2703.75, usd: 299.44 });
    expect(b.resultado).toEqual({ mxn: 1301.25, exacto: true });
    // Lo que los aviones le compraron (los cargos de bodega).
    expect(b.cargos_a_aviones).toEqual({
      n: 4,
      mxn: 1100.01,
      usd: 100,
      mxn_total: 2950.01,
      sin_tc_n: 0,
    });
    expect(b.inventario).toEqual({
      productos: 1,
      piezas: 30,
      valor_mxn: 11266.5,
      valor_usd_sin_tc: null,
      tc_hoy: 18.4,
    });
    // El detalle del Excel no sale en la respuesta de la pantalla.
    expect(b).not.toHaveProperty('_detalle');
    // Con T.C. propio en el único dólar, no se consulta el oficial.
    expect(inventory.tcOficialDe).not.toHaveBeenCalled();
    // Sin fechas: todo el historial (el cardex no se recorta).
    expect(inventory.tiendaResumen).toHaveBeenCalledWith({});
    expect(inventory.resumenTiendita).toHaveBeenCalledWith(
      '0001-01-01',
      '9999-12-31',
    );
  });

  it('un gasto propio en dólares sin T.C. usa el oficial de SU día (una consulta por fecha)', async () => {
    const { service, inventory } = armar({
      gastosTienda: [
        { ...GASTOS[3], tc_gasto: null },
        { ...GASTOS[3], id: 't-5', tc_gasto: null },
      ],
    });
    const b = await service.balance({
      desde: '2026-11-01',
      hasta: '2026-11-30',
    });
    expect(inventory.tcOficialDe).toHaveBeenCalledTimes(1);
    expect(inventory.tcOficialDe).toHaveBeenCalledWith('2026-11-15');
    // 2 × 10 USD × 18 (oficial) = 360
    expect(b.gastos_operacion.total_mxn).toBe(360);
    expect(b.resultado.mxn).toBe(1640);
    expect(inventory.resumenTiendita).toHaveBeenCalledWith(
      '2026-11-01',
      '2026-11-30',
    );
  });

  it('sin T.C. propio ni oficial: el resultado queda vacío y lo avisa (jamás un USD como MXN)', async () => {
    const { service, inventory } = armar({
      gastosTienda: [{ ...GASTOS[3], tc_gasto: null }],
    });
    inventory.tcOficialDe.mockResolvedValue(null);
    const b = await service.balance({});
    expect(b.gastos_operacion.total_mxn).toBeNull();
    expect(b.resultado).toEqual({ mxn: null, exacto: false });
    expect(b.avisos.join(' ')).toContain('sin tipo de cambio');
  });

  it('periodo al revés ⇒ 400 sin leer nada', async () => {
    const { service, consultas, inventory } = armar();
    await expect(
      service.balance({ desde: '2026-12-01', hasta: '2026-11-01' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(consultas).toHaveLength(0);
    expect(inventory.tiendaResumen).not.toHaveBeenCalled();
  });

  it('el Excel lleva las cuatro hojas con los MISMOS números del balance', async () => {
    const { service, pyservices } = armar({
      gastosTienda: GASTOS,
      cargosBodega: CARGOS,
      movimientos: MOVS,
      items: ITEMS,
      aviones: AVIONES,
    });
    const r = await service.balanceXlsx({});
    expect(r.filename).toBe('balance-air-shop.xlsx');
    const llamadas = pyservices.generateTablaXlsx.mock.calls as unknown[][];
    const payload = llamadas[0][0] as {
      titulo: string;
      hojas: {
        titulo: string;
        filas: unknown[][];
        totales?: unknown[];
      }[];
    };
    expect(payload.titulo).toBe('Balance Air Shop');
    expect(payload.hojas.map((h) => h.titulo)).toEqual([
      'Resumen',
      'Ventas',
      'Gastos',
      'Inventario',
    ]);
    const [resumen, ventas, gastos, inventario] = payload.hojas;
    expect(resumen.filas.slice(0, 5)).toEqual([
      ['(+) Ventas a los aviones', 10000, null],
      ['(−) Costo de lo vendido', 8000, null],
      ['(=) Utilidad de ventas', 2000, null],
      ['(−) Gastos de la tienda', 698.75, 10],
      ['(=) RESULTADO', 1301.25, null],
    ]);
    expect(ventas.filas).toHaveLength(4);
    // Salida repartida entre dos aviones: la cantidad no se repite por fila.
    expect(ventas.filas[2][4]).toBeNull();
    expect(ventas.filas[0]).toEqual([
      '26/11/2026',
      'XA-VGV',
      'Aceite 15W-50',
      'AS15W50',
      4,
      1000,
      'MXN',
      1000,
    ]);
    expect(gastos.filas.map((f) => f[1])).toEqual([
      'Pago de compra',
      'Mercancía por registrar',
      'Gasto de la tienda',
      'Gasto de la tienda',
    ]);
    expect(gastos.filas[2].slice(3, 5)).toEqual(['DHL', 'Envío DHL']);
    expect(inventario.totales).toEqual([
      'TOTALES',
      30,
      null,
      11266.5,
      0,
      10000,
      2000,
    ]);
  });

  it('la vista en pantalla manda a pyservices el MISMO payload del Excel + archivo y generado', async () => {
    const mundo = {
      gastosTienda: GASTOS,
      cargosBodega: CARGOS,
      movimientos: MOVS,
      items: ITEMS,
      aviones: AVIONES,
    };
    const a = armar(mundo);
    await a.service.balanceXlsx({ desde: '2026-11-01', hasta: '2026-11-30' });
    const b = armar(mundo);
    const antes = Date.now();
    const r = await b.service.balanceLibro({
      desde: '2026-11-01',
      hasta: '2026-11-30',
    });
    const despues = Date.now();

    const delExcel = (
      a.pyservices.generateTablaXlsx.mock.calls as unknown[][]
    )[0][0] as Record<string, unknown>;
    const llamadas = b.pyservices.generateTablaLibro.mock.calls as unknown[][];
    expect(llamadas).toHaveLength(1);
    const { archivo, generado, ...delLibro } = llamadas[0][0] as Record<
      string,
      unknown
    > & { archivo: string; generado: string };
    // Una sola armadura: pantalla y descarga no pueden traer otros números.
    expect(delLibro).toEqual(delExcel);
    expect(archivo).toBe('balance-air-shop.xlsx');
    const t = Date.parse(generado);
    expect(t).toBeGreaterThanOrEqual(antes);
    expect(t).toBeLessThanOrEqual(despues);
    // El .xlsx NO se genera para pintar la pantalla.
    expect(b.pyservices.generateTablaXlsx).not.toHaveBeenCalled();

    // El API solo transporta el libro: sale tal cual lo dio pyservices.
    expect(r).toEqual({
      libro: LIBRO_FALSO,
      desde: '2026-11-01',
      hasta: '2026-11-30',
      archivo: 'balance-air-shop.xlsx',
    });
    expect(r.libro).toBe(LIBRO_FALSO);
  });

  it('la vista en pantalla sin periodo devuelve desde/hasta en null (todo el historial)', async () => {
    const { service } = armar();
    const r = await service.balanceLibro();
    expect(r.desde).toBeNull();
    expect(r.hasta).toBeNull();
    expect(r.archivo).toBe('balance-air-shop.xlsx');
  });

  it('la vista en pantalla con el periodo al revés ⇒ 400 sin leer nada ni llamar a pyservices', async () => {
    const { service, consultas, inventory, pyservices } = armar();
    await expect(
      service.balanceLibro({ desde: '2026-12-01', hasta: '2026-11-01' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(consultas).toHaveLength(0);
    expect(inventory.tiendaResumen).not.toHaveBeenCalled();
    expect(pyservices.generateTablaLibro).not.toHaveBeenCalled();
  });
});
