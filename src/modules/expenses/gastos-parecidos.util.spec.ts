import {
  DUP_DIAS_CON_PROVEEDOR,
  DUP_DIAS_SIN_PROVEEDOR,
  PARECIDOS_MAX,
  diasEntre,
  fichaParecido,
  motivoParecido,
  parecidosDe,
  rangoDeLectura,
  sumarDias,
} from './gastos-parecidos.util';

/**
 * 3-dic-2026 (API 0.0.157) · pedido de la oficina resolviendo el pre-cierre:
 * «¿hay manera de que nos salga con cuál gasto lo está relacionando?». La
 * bandera «¿Duplicado?» no guarda con quién chocó: se vuelve a aplicar la
 * regla del alta al leer.
 */

type Fila = Record<string, unknown>;
const g = (id: string, extra: Fila = {}): Fila => ({
  id,
  monto: '100.00',
  moneda: 'MXN',
  fecha_gasto: '2026-11-25',
  proveedor_id: null,
  categoria: 'GAS',
  created_at: '2026-11-26T16:34:00+00:00',
  ...extra,
});

describe('motivoParecido: la MISMA regla que marca al capturar', () => {
  it('las ventanas son las del alta: ±7 días con proveedor, ±3 sin él', () => {
    expect(DUP_DIAS_CON_PROVEEDOR).toBe(7);
    expect(DUP_DIAS_SIN_PROVEEDOR).toBe(3);
  });

  it('mismo proveedor + monto + moneda, hasta 7 días', () => {
    const a = g('a', { proveedor_id: 'p1', categoria: 'OPERACIONES' });
    const b = (fecha: string, extra: Fila = {}) =>
      g('b', { proveedor_id: 'p1', fecha_gasto: fecha, ...extra });
    expect(motivoParecido(a, b('2026-11-25'))).toBe('MISMO_PROVEEDOR');
    expect(motivoParecido(a, b('2026-12-02'))).toBe('MISMO_PROVEEDOR');
    expect(motivoParecido(a, b('2026-11-18'))).toBe('MISMO_PROVEEDOR');
    expect(motivoParecido(a, b('2026-12-03'))).toBeNull();
    // Con proveedor la categoría no importa (regla del diseño funcional).
    expect(motivoParecido(a, b('2026-11-26', { categoria: 'FBO' }))).toBe(
      'MISMO_PROVEEDOR',
    );
  });

  it('sin proveedor (capturas de la app): misma categoría, hasta 3 días', () => {
    const a = g('a');
    expect(motivoParecido(a, g('b', { fecha_gasto: '2026-11-28' }))).toBe(
      'MISMA_CATEGORIA',
    );
    expect(motivoParecido(a, g('b', { fecha_gasto: '2026-11-29' }))).toBeNull();
    expect(motivoParecido(a, g('b', { categoria: 'COMIDA' }))).toBeNull();
  });

  it('uno con proveedor y el otro sin él: cuenta la categoría (la oficina se lo puso después)', () => {
    const marcado = g('a', { proveedor_id: 'p1' });
    expect(motivoParecido(marcado, g('b'))).toBe('MISMA_CATEGORIA');
    expect(motivoParecido(g('a'), g('b', { proveedor_id: 'p1' }))).toBe(
      'MISMA_CATEGORIA',
    );
  });

  it('proveedores DISTINTOS no son parecidos aunque compartan categoría y monto', () => {
    expect(
      motivoParecido(
        g('a', { proveedor_id: 'p1' }),
        g('b', { proveedor_id: 'p2' }),
      ),
    ).toBeNull();
  });

  it('el monto se compara al centavo y la moneda debe ser la misma', () => {
    const a = g('a');
    expect(motivoParecido(a, g('b', { monto: 100 }))).toBe('MISMA_CATEGORIA');
    expect(motivoParecido(a, g('b', { monto: '100.0' }))).toBe(
      'MISMA_CATEGORIA',
    );
    expect(motivoParecido(a, g('b', { monto: '100.01' }))).toBeNull();
    expect(motivoParecido(a, g('b', { moneda: 'USD' }))).toBeNull();
  });

  it('nunca consigo mismo, ni con datos ilegibles', () => {
    const a = g('a');
    expect(motivoParecido(a, g('a'))).toBeNull();
    expect(motivoParecido(a, g('b', { fecha_gasto: null }))).toBeNull();
    expect(motivoParecido(a, g('b', { monto: null }))).toBeNull();
    expect(motivoParecido(g('a', { monto: 'x' }), g('b'))).toBeNull();
    expect(motivoParecido({}, g('b'))).toBeNull();
  });
});

describe('parecidosDe: del más probable al menos', () => {
  it('caso de la captura: la propina de $100 en efectivo del 25-nov y su pareja', () => {
    const marcado = g('marcado', { origen: 'PILOTO' });
    const pareja = g('pareja', {
      fecha_gasto: '2026-11-25',
      created_at: '2026-11-26T16:30:00+00:00',
      capturado_en: '2026-11-25T23:10:00+00:00',
      medio_pago: 'EFECTIVO',
      notas: 'propina efectivo combustible\nsegunda línea',
      lugar: null,
      vuelo_id: 'v-489',
      vuelo: { folio: 489 },
      aeronave: { matricula: 'XB-PEV' },
      captura: [{ nombre: 'Gregorio Jurado' }],
      origen: 'PILOTO',
      conciliado: false,
      duplicado_sospechado: false,
      estatus_comprobante: 'SIN_COMPROBANTE',
      foto_url: null,
    });
    const r = parecidosDe(marcado, [
      marcado,
      pareja,
      g('otro-monto', { monto: 150 }),
    ]);
    expect(r.total).toBe(1);
    expect(r.parecidos).toEqual([
      {
        id: 'pareja',
        fecha_gasto: '2026-11-25',
        monto: 100,
        moneda: 'MXN',
        categoria: 'GAS',
        medio_pago: 'EFECTIVO',
        tarjeta_terminacion: null,
        proveedor: null,
        lugar: null,
        nota: 'propina efectivo combustible',
        matricula: 'XB-PEV',
        vuelo_id: 'v-489',
        vuelo_folio: 489,
        capturado_por: 'Gregorio Jurado',
        capturado_en: '2026-11-25T23:10:00+00:00',
        origen: 'PILOTO',
        conciliado: false,
        duplicado_sospechado: false,
        estatus_comprobante: 'SIN_COMPROBANTE',
        foto_url: null,
        folio_ticket: null,
        motivo: 'MISMA_CATEGORIA',
        dias: 0,
      },
    ]);
  });

  it('orden: primero el más cercano en fecha; a igual fecha, el capturado más cerca en el tiempo', () => {
    const marcado = g('m', { created_at: '2026-11-26T16:00:00+00:00' });
    const r = parecidosDe(marcado, [
      g('dos-dias', { fecha_gasto: '2026-11-27' }),
      g('mismo-dia-lejos', { created_at: '2026-11-30T10:00:00+00:00' }),
      g('mismo-dia-cerca', { created_at: '2026-11-26T16:05:00+00:00' }),
      g('un-dia-antes', { fecha_gasto: '2026-11-24' }),
    ]);
    expect(r.parecidos.map((p) => [p.id, p.dias])).toEqual([
      ['mismo-dia-cerca', 0],
      ['mismo-dia-lejos', 0],
      ['un-dia-antes', -1],
      ['dos-dias', 2],
    ]);
  });

  it(`viajan hasta ${PARECIDOS_MAX}; el total dice cuántos hay (montos que se repiten mucho)`, () => {
    const marcado = g('m');
    const universo = Array.from({ length: 12 }, (_, i) =>
      g(`p${String(i).padStart(2, '0')}`),
    );
    const r = parecidosDe(marcado, [...universo, ...universo]);
    expect(r.total).toBe(12);
    expect(r.parecidos).toHaveLength(PARECIDOS_MAX);
  });

  it('sin pareja (se borró o se corrigió): lista vacía, que también es información', () => {
    expect(parecidosDe(g('m'), [g('m'), g('x', { monto: 99 })])).toEqual({
      parecidos: [],
      total: 0,
    });
  });

  it('la ficha recorta la nota larga y tolera relaciones vacías', () => {
    const f = fichaParecido(
      g('m'),
      g('o', {
        notas: 'x'.repeat(300),
        proveedor: null,
        aeronave: [],
        vuelo: null,
        captura: null,
        capturado_en: null,
      }),
      'MISMA_CATEGORIA',
    );
    expect(f.nota).toHaveLength(140);
    expect(f.nota?.endsWith('…')).toBe(true);
    expect(f.proveedor).toBeNull();
    expect(f.matricula).toBeNull();
    expect(f.vuelo_folio).toBeNull();
    expect(f.capturado_por).toBeNull();
    // Sin sello de la app, la captura es `created_at`.
    expect(f.capturado_en).toBe('2026-11-26T16:34:00+00:00');
  });
});

describe('rangoDeLectura y fechas', () => {
  it('los montos de los marcados y el rango que la regla puede alcanzar (±7 días)', () => {
    expect(
      rangoDeLectura([
        g('a', { monto: '200.00', fecha_gasto: '2026-11-27' }),
        g('b', { monto: 100, fecha_gasto: '2026-11-25' }),
        g('c', { monto: '100.00', fecha_gasto: '2026-09-03' }),
      ]),
    ).toEqual({ montos: [100, 200], desde: '2026-08-27', hasta: '2026-12-04' });
  });

  it('nada legible ⇒ null (no se lee nada)', () => {
    expect(rangoDeLectura([])).toBeNull();
    expect(rangoDeLectura([g('a', { monto: null })])).toBeNull();
    expect(rangoDeLectura([g('a', { fecha_gasto: 'ayer' })])).toBeNull();
  });

  it('diasEntre y sumarDias cruzan mes y año sin zona horaria', () => {
    expect(diasEntre('2026-11-25', '2026-12-02')).toBe(7);
    expect(diasEntre('2026-12-31', '2027-01-01')).toBe(1);
    expect(diasEntre('2026-11-25', '2026-11-23T05:00:00+00:00')).toBe(-2);
    expect(diasEntre('2026-11-25', null)).toBeNull();
    expect(sumarDias('2026-03-01', -7)).toBe('2026-02-22');
    expect(sumarDias('2026-12-28', 7)).toBe('2027-01-04');
  });
});
