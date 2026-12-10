import {
  armarBalanceTienda,
  claseGastoTienda,
  type GastoTiendaFila,
  type VentasTiendaInsumo,
} from './tienda-balance.util';

/**
 * BALANCE DE LA TIENDA «AIR SHOP» (10-dic-2026, invariante 153).
 * Los gastos de abajo son los REALES de producción al 10-dic-2026 (los 12
 * que la migración 20261210000001 marcó como TIENDA) más casos de borde.
 */

const ventasNov: VentasTiendaInsumo = {
  ventas_mxn: 60846.44,
  costo_ventas_mxn: 48677.15,
  utilidad_mxn: 12169.29,
  ventas_usd: null,
  costo_ventas_usd: null,
  utilidad_usd: null,
  unidades_vendidas: 37,
  productos_con_ventas: 9,
  ventas_sin_utilidad: 0,
};

const g = (
  p: Partial<GastoTiendaFila> & Pick<GastoTiendaFila, 'monto' | 'moneda'>,
): GastoTiendaFila => ({
  id: p.id ?? `g-${Math.random()}`,
  fecha_gasto: p.fecha_gasto ?? '2026-11-10',
  categoria: p.categoria ?? 'REFACCION',
  tc_gasto: p.tc_gasto ?? null,
  compra_id: p.compra_id ?? null,
  compra_rol: p.compra_rol ?? null,
  medio_pago: p.medio_pago ?? 'TARJETA_CORP',
  conciliado: p.conciliado ?? false,
  notas: p.notas ?? null,
  monto: p.monto,
  moneda: p.moneda,
});

describe('claseGastoTienda', () => {
  it('un gasto con compra es COMPRA, sea cual sea su categoría o rol', () => {
    expect(claseGastoTienda({ compra_id: 'c1', categoria: 'REFACCION' })).toBe(
      'COMPRA',
    );
    expect(claseGastoTienda({ compra_id: 'c1', categoria: 'PAQUETERIA' })).toBe(
      'COMPRA',
    );
    expect(claseGastoTienda({ compra_id: 'c1', categoria: 'OTRO' })).toBe(
      'COMPRA',
    );
  });

  it('una refacción sin compra es mercancía por registrar', () => {
    expect(claseGastoTienda({ compra_id: null, categoria: 'REFACCION' })).toBe(
      'MERCANCIA_POR_REGISTRAR',
    );
  });

  it('lo demás es gasto de operación de la tienda', () => {
    for (const categoria of [
      'PAQUETERIA',
      'SERVICIOS',
      'OPERACIONES',
      'OTRO',
    ]) {
      expect(claseGastoTienda({ compra_id: null, categoria })).toBe(
        'OPERACION',
      );
    }
  });
});

describe('armarBalanceTienda', () => {
  it('sin gastos: el resultado es la utilidad de ventas', () => {
    const b = armarBalanceTienda({
      ventas: ventasNov,
      gastos: [],
      tcOficialDe: () => null,
    });
    expect(b.ventas.mxn).toBe(60846.44);
    expect(b.ventas.costo_mxn).toBe(48677.15);
    expect(b.ventas.utilidad_mxn).toBe(12169.29);
    expect(b.gastos_operacion).toEqual({
      n: 0,
      mxn: 0,
      usd: 0,
      usd_en_mxn: 0,
      sin_tc_n: 0,
      total_mxn: 0,
    });
    expect(b.resultado).toEqual({ mxn: 12169.29, exacto: true });
    expect(b.avisos).toEqual([]);
  });

  it('los pagos de compras y la mercancía por registrar NO restan (son inventario)', () => {
    // Producción, noviembre: Compra #20 (Aircraft Spruce, USD), Compra #23
    // (Mercado Libre, MXN) y la refacción suelta «Compra #14 PRUEBA».
    const b = armarBalanceTienda({
      ventas: ventasNov,
      gastos: [
        g({
          monto: 289.44,
          moneda: 'USD',
          compra_id: 'c20',
          compra_rol: 'MERCANCIA',
        }),
        g({
          monto: 503.75,
          moneda: 'MXN',
          compra_id: 'c23',
          compra_rol: 'MERCANCIA',
        }),
        g({ monto: 300, moneda: 'USD' }),
      ],
      tcOficialDe: () => null,
    });
    expect(b.compras_pagadas).toEqual({ n: 2, mxn: 503.75, usd: 289.44 });
    expect(b.mercancia_por_registrar).toEqual({ n: 1, mxn: 0, usd: 300 });
    expect(b.pagado_total).toEqual({ n: 3, mxn: 503.75, usd: 589.44 });
    expect(b.gastos_operacion.n).toBe(0);
    // El resultado NO se mueve: ese dinero está en el inventario.
    expect(b.resultado).toEqual({ mxn: 12169.29, exacto: true });
    expect(b.avisos).toEqual([
      'Hay 1 refacción capturada como gasto que falta registrar como compra para que entre al inventario.',
    ]);
  });

  it('un envío ligado a una compra tampoco resta (su costo ya va prorrateado a la mercancía)', () => {
    const b = armarBalanceTienda({
      ventas: ventasNov,
      gastos: [
        g({
          monto: 200,
          moneda: 'MXN',
          categoria: 'PAQUETERIA',
          compra_id: 'c15',
          compra_rol: 'ENVIO',
        }),
      ],
      tcOficialDe: () => null,
    });
    expect(b.compras_pagadas).toEqual({ n: 1, mxn: 200, usd: 0 });
    expect(b.gastos_operacion.total_mxn).toBe(0);
    expect(b.resultado.mxn).toBe(12169.29);
  });

  it('los gastos propios de la tienda SÍ restan; los dólares con su T.C.', () => {
    const b = armarBalanceTienda({
      ventas: ventasNov,
      gastos: [
        g({ monto: 1500, moneda: 'MXN', categoria: 'SERVICIOS' }),
        g({ monto: 669.29, moneda: 'MXN', categoria: 'OTRO' }),
        // 100 USD con su T.C. propio (el del banco al conciliar).
        g({
          monto: 100,
          moneda: 'USD',
          categoria: 'PAQUETERIA',
          tc_gasto: 18.5,
        }),
      ],
      tcOficialDe: () => 99, // no se usa: el gasto trae el suyo
    });
    expect(b.gastos_operacion).toEqual({
      n: 3,
      mxn: 2169.29,
      usd: 100,
      usd_en_mxn: 1850,
      sin_tc_n: 0,
      total_mxn: 4019.29,
    });
    expect(b.resultado).toEqual({ mxn: 8150, exacto: true });
  });

  it('un gasto en dólares sin T.C. propio usa el oficial de SU fecha', () => {
    const pedidas: string[] = [];
    const b = armarBalanceTienda({
      ventas: ventasNov,
      gastos: [
        g({
          monto: 50,
          moneda: 'USD',
          categoria: 'OTRO',
          fecha_gasto: '2026-11-21',
        }),
      ],
      tcOficialDe: (f) => {
        pedidas.push(f);
        return 18.2;
      },
    });
    expect(pedidas).toEqual(['2026-11-21']);
    expect(b.gastos_operacion.usd_en_mxn).toBe(910);
    expect(b.resultado).toEqual({ mxn: 11259.29, exacto: true });
  });

  it('JAMÁS un dólar sumado como peso: sin ningún T.C. el resultado queda vacío y lo dice', () => {
    const b = armarBalanceTienda({
      ventas: ventasNov,
      gastos: [
        g({ monto: 1000, moneda: 'MXN', categoria: 'OTRO' }),
        g({ monto: 75.5, moneda: 'USD', categoria: 'SERVICIOS' }),
      ],
      tcOficialDe: () => null,
    });
    expect(b.gastos_operacion).toEqual({
      n: 2,
      mxn: 1000,
      usd: 75.5,
      usd_en_mxn: null,
      sin_tc_n: 1,
      total_mxn: null,
    });
    expect(b.resultado).toEqual({ mxn: null, exacto: false });
    expect(b.avisos[0]).toBe(
      'Hay 1 gasto en dólares sin tipo de cambio ($75.50 USD): no se puede pasar a pesos y el resultado queda vacío. Ponle el tipo de cambio al gasto.',
    );
  });

  it('la utilidad en dólares de ventas sin T.C. va aparte y el resultado no es exacto', () => {
    const b = armarBalanceTienda({
      ventas: {
        ...ventasNov,
        ventas_usd: 1304.99,
        costo_ventas_usd: 1043.99,
        utilidad_usd: 261,
      },
      gastos: [],
      tcOficialDe: () => null,
    });
    expect(b.ventas.utilidad_usd).toBe(261);
    expect(b.resultado).toEqual({ mxn: 12169.29, exacto: false });
    expect(b.avisos).toEqual([
      'Hay $261.00 USD de utilidad de ventas sin tipo de cambio: van aparte, no entran al resultado en pesos.',
    ]);
  });

  it('sin ventas en el periodo: la utilidad cuenta como 0 y los gastos dejan el resultado negativo', () => {
    const b = armarBalanceTienda({
      ventas: {
        ventas_mxn: null,
        costo_ventas_mxn: null,
        utilidad_mxn: null,
        ventas_usd: null,
        costo_ventas_usd: null,
        utilidad_usd: null,
        unidades_vendidas: 0,
        productos_con_ventas: 0,
        ventas_sin_utilidad: 0,
      },
      gastos: [g({ monto: 350, moneda: 'MXN', categoria: 'PAQUETERIA' })],
      tcOficialDe: () => null,
    });
    expect(b.ventas.mxn).toBeNull();
    expect(b.resultado).toEqual({ mxn: -350, exacto: true });
  });

  it('los 12 gastos reales de la tienda (10-dic-2026): nada resta, todo es mercancía', () => {
    const reales: GastoTiendaFila[] = [
      g({ monto: 425.0, moneda: 'USD', fecha_gasto: '2026-10-27' }),
      g({
        monto: 503.75,
        moneda: 'MXN',
        fecha_gasto: '2026-11-13',
        compra_id: 'c23',
        compra_rol: 'MERCANCIA',
        medio_pago: 'PAYWISE',
      }),
      g({
        monto: 2200.0,
        moneda: 'MXN',
        fecha_gasto: '2026-10-25',
        medio_pago: 'EFECTIVO',
      }),
      g({
        monto: 27023.36,
        moneda: 'MXN',
        fecha_gasto: '2026-09-14',
        medio_pago: 'TRANSFERENCIA',
      }),
      g({
        monto: 289.44,
        moneda: 'USD',
        fecha_gasto: '2026-11-09',
        compra_id: 'c20',
        compra_rol: 'MERCANCIA',
      }),
      g({ monto: 300.0, moneda: 'USD', fecha_gasto: '2026-11-02' }),
      g({
        monto: 641.9,
        moneda: 'MXN',
        fecha_gasto: '2026-10-12',
        compra_id: 'c8',
        compra_rol: 'MERCANCIA',
        medio_pago: 'PAYWISE',
      }),
      g({ monto: 422.86, moneda: 'USD', fecha_gasto: '2026-09-01' }),
      g({ monto: 794.61, moneda: 'USD', fecha_gasto: '2026-09-24' }),
      g({ monto: 516.35, moneda: 'USD', fecha_gasto: '2026-07-27' }),
      g({ monto: 722.9, moneda: 'USD', fecha_gasto: '2026-08-06' }),
      g({
        monto: 3550.0,
        moneda: 'MXN',
        fecha_gasto: '2026-09-28',
        medio_pago: 'EFECTIVO',
      }),
    ];
    const b = armarBalanceTienda({
      ventas: ventasNov,
      gastos: reales,
      tcOficialDe: () => null,
    });
    // Los mismos totales que dio la base al aplicar la migración.
    expect(b.pagado_total).toEqual({ n: 12, mxn: 33919.01, usd: 3471.16 });
    expect(b.compras_pagadas).toEqual({ n: 3, mxn: 1145.65, usd: 289.44 });
    expect(b.mercancia_por_registrar).toEqual({
      n: 9,
      mxn: 32773.36,
      usd: 3181.72,
    });
    expect(b.gastos_operacion.n).toBe(0);
    expect(b.resultado).toEqual({ mxn: 12169.29, exacto: true });
  });
});
