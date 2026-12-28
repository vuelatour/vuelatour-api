import {
  historialConSaldo,
  tramoDeReposicion,
  tramoPendiente,
} from '../../common/caja-chica-saldo.util';
import {
  TIPO_REPOSICION_PARCIAL,
  armarExcelCaja,
  tablaXlsxDeCaja,
  type EntradaLibroXlsx,
  type FondoXlsx,
} from './caja-chica-reposicion-xlsx';

/**
 * EL EXCEL «POR REPONER» TRAS UNA REPOSICIÓN PARCIAL (28-dic-2026, invariante
 * 156). La oficina: «en el excel me dice que hay que reponerme esos 4000 pero
 * no me arroja los gastos en que gastó esos 4000 … me preguntan». Caja real
 * de un piloto dado de baja (fondo fijo de $4,000): tras la reposición del
 * 25-nov gastó $4,444 en 14 gastos y el 16-dic se le repusieron solo $444.
 *
 * Los 14 gastos y las dos reposiciones del final son los REALES de prod; lo
 * anterior al 25-nov se resume en una entrega y tres gastos (también reales)
 * para llegar al mismo saldo de $4,000.
 */
const base = (
  id: string,
  fecha: string,
  creado: string,
): Omit<EntradaLibroXlsx, 'tipo' | 'origen' | 'monto'> => ({
  id,
  fecha,
  created_at: creado,
  notas: null,
  referencia: null,
  categoria: null,
  lugar: null,
  vuelo_folio: null,
  registrado_por_nombre: 'Encargada de caja',
  autorizado_por_nombre: null,
});
const gasto = (
  id: string,
  fecha: string,
  monto: number,
  creado: string,
  categoria = 'TAXI',
): EntradaLibroXlsx => ({
  ...base(id, fecha, creado),
  tipo: 'GASTO',
  origen: 'gasto',
  monto: -monto,
  categoria,
  registrado_por_nombre: 'Piloto',
});
const repo = (
  id: string,
  fecha: string,
  monto: number,
  creado: string,
  notas: string | null = null,
): EntradaLibroXlsx => ({
  ...base(id, fecha, creado),
  tipo: 'REPOSICION',
  origen: 'caja',
  monto,
  notas,
});

const HASTA_EL_25_NOV: EntradaLibroXlsx[] = [
  repo('ini', '2026-10-19', 4000, '2026-10-19T18:15:41+00:00'),
  gasto('7e67206e', '2026-11-22', 50, '2026-11-22T19:32:35+00:00', 'COMIDA'),
  gasto('c58e3447', '2026-11-22', 200, '2026-11-22T19:33:02+00:00'),
  gasto('7de9157c', '2026-11-22', 1000, '2026-11-23T23:20:35+00:00'),
  repo('ddd91e53', '2026-11-25', 1250, '2026-11-25T18:47:17+00:00'),
];
const CATORCE_GASTOS: EntradaLibroXlsx[] = [
  gasto('b493972e', '2026-11-30', 250, '2026-12-01T01:43:57+00:00'),
  gasto('db7fb12a', '2026-11-30', 280, '2026-12-01T01:44:11+00:00', 'COMIDA'),
  gasto('8ee37050', '2026-11-30', 220, '2026-12-01T01:44:46+00:00'),
  gasto('9e0245bc', '2026-11-30', 280, '2026-12-01T01:45:05+00:00'),
  gasto('76663e69', '2026-11-30', 315, '2026-12-01T01:45:25+00:00', 'COMIDA'),
  gasto('0da75a22', '2026-12-01', 240, '2026-12-01T18:15:38+00:00'),
  gasto('d4ed66ba', '2026-12-01', 230, '2026-12-02T02:08:23+00:00'),
  gasto('1465e47b', '2026-12-01', 140, '2026-12-02T02:09:31+00:00'),
  gasto('b83a56fa', '2026-12-01', 289, '2026-12-02T02:10:00+00:00', 'COMIDA'),
  gasto('3f4b961c', '2026-12-07', 100, '2026-12-07T20:25:13+00:00', 'OTRO'),
  gasto('767e8a66', '2026-12-07', 1000, '2026-12-07T23:31:37+00:00', 'OTRO'),
  gasto('81fbd86d', '2026-12-13', 400, '2026-12-13T21:18:51+00:00'),
  gasto('7efbe83b', '2026-12-14', 300, '2026-12-14T23:01:03+00:00'),
  gasto('b79d3f25', '2026-12-15', 400, '2026-12-15T22:05:31+00:00'),
];
const PARCIAL = repo(
  '5aee6f29',
  '2026-12-16',
  444,
  '2026-12-16T19:33:49+00:00',
  'reembolso negativo 444 gastos del piloto .',
);
const LIBRO = [...HASTA_EL_25_NOV, ...CATORCE_GASTOS, PARCIAL];

const FONDO: FondoXlsx = {
  responsable: 'Piloto Ejemplo',
  moneda: 'MXN',
  es_acumulada: false,
  monto_fondo: 4000,
  caja_madre: 'Encargada de caja',
};
const AHORA = new Date('2026-12-28T15:30:00Z');
const OPTS = { esAcumulada: false, montoFondo: 4000 };

const pendiente = (entradas: EntradaLibroXlsx[], avisosExtra?: string[]) =>
  armarExcelCaja({
    modo: 'pendiente',
    fondo: FONDO,
    tramo: tramoPendiente(historialConSaldo(entradas, OPTS)),
    extras: new Map(),
    hoy: '2026-12-28',
    ahora: AHORA,
    avisosExtra,
  });
const dato = (
  p: { encabezado: Array<{ etiqueta: string; valor?: unknown }> },
  etiqueta: string,
) => p.encabezado.find((d) => d.etiqueta === etiqueta)?.valor;

describe('Excel «Por reponer» tras una reposición parcial (caso real: $4,444 − $444 = $4,000)', () => {
  const { payload: p, filename } = pendiente(LIBRO);

  it('lista los 14 gastos y, al final, la reposición de $444 como «Reposición parcial»', () => {
    expect(p.filas).toHaveLength(15);
    expect(
      p.filas.slice(0, 14).every((f) => f.tipo === 'Gasto en efectivo'),
    ).toBe(true);
    expect(p.filas[0]).toMatchObject({
      fecha: '2026-11-30',
      gasto: 250,
      otro: null,
      saldo: 3750,
      por_reponer: 250,
    });
    expect(p.filas[13]).toMatchObject({
      fecha: '2026-12-15',
      gasto: 400,
      saldo: -444,
      por_reponer: 4444,
    });
    expect(TIPO_REPOSICION_PARCIAL).toBe('Reposición parcial');
    expect(p.filas[14]).toMatchObject({
      fecha: '2026-12-16',
      tipo: 'Reposición parcial',
      descripcion: 'reembolso negativo 444 gastos del piloto .',
      gasto: null,
      otro: 444,
      saldo: 0,
      por_reponer: 4000,
      resaltar: false,
    });
  });

  it('la fila TOTAL suma lo que cada columna enseña', () => {
    expect(p.n_gastos).toBe(14);
    expect(p.total_gastos).toBe(4444);
    expect(p.total_otros).toBe(444);
  });

  it('el encabezado dice cuál fue la última reposición, que fue parcial, y desde cuál se cuenta', () => {
    expect(dato(p, 'Corte al')).toBe('28/12/2026');
    expect(dato(p, 'Última reposición')).toBe(
      '16/12/2026 · $444.00 (parcial: quedaron $4,000.00 por reponer)',
    );
    expect(dato(p, 'Última reposición que dejó la caja completa')).toBe(
      '25/11/2026 · $1,250.00',
    );
    expect(dato(p, 'Periodo pendiente')).toBe('del 30/11/2026 al 15/12/2026');
    expect(p.titulo).toBe('Por reponer · caja chica · Piloto Ejemplo');
    expect(p.hoja).toBe('Por reponer');
    expect(filename).toBe('Por reponer caja Piloto Ejemplo 2026-12-28.xlsx');
  });

  it('los totales cuadran a la vista: 4,000 − 4,444 + 444 = 0 en caja; por reponer 4,000', () => {
    expect(p.totales.map((d) => [d.etiqueta, d.valor])).toEqual([
      ['Gastos del periodo', '14 gastos'],
      ['Saldo del libro al abrir el periodo', 4000],
      ['Por reponer que venía de antes', 0],
      ['Σ gastos del periodo', 4444],
      ['Reposiciones parciales del periodo', 444],
      ['Saldo del libro hoy', 0],
      ['POR REPONER HOY', 4000],
    ]);
    const nota = (etiqueta: string) =>
      p.totales.find((d) => d.etiqueta === etiqueta)?.nota;
    expect(nota('Gastos del periodo')).toBe(
      'Desde la reposición del 25/11/2026, la última que dejó la caja completa',
    );
    expect(nota('Saldo del libro al abrir el periodo')).toBe(
      'Tras la reposición del 25/11/2026',
    );
    expect(nota('Por reponer que venía de antes')).toBeUndefined();
    expect(nota('Reposiciones parciales del periodo')).toBe(
      '1 reposición · ya se entregó: se resta de lo gastado',
    );
    expect(p.totales[p.totales.length - 1].destacado).toBe(true);
  });

  it('el aviso explica por qué se listan gastos de antes de la última reposición', () => {
    expect(p.avisos).toEqual([
      'La última reposición (16/12/2026 · $444.00) no dejó la caja completa: quedaron $4,000.00 por reponer. Por eso se listan todos los gastos desde la última reposición que sí la dejó completa (25/11/2026); la reposición parcial aparece como renglón y ya está restada.',
    ]);
    // Los avisos de quien llama (caja madre) van después.
    expect(pendiente(LIBRO, ['otro aviso']).payload.avisos[1]).toBe(
      'otro aviso',
    );
  });

  it('el respaldo genérico lleva lo mismo', () => {
    const t = tablaXlsxDeCaja(p);
    expect(t.filas).toHaveLength(15);
    expect(t.filas[14][1]).toBe('Reposición parcial');
    expect(t.filas[14][7]).toBe(444);
    expect(t.totales?.[1]).toBe('14 gastos');
    expect(t.totales?.[6]).toBe(4444);
    expect(t.totales?.[7]).toBe(444);
  });

  it('dos parciales: plural en la nota y en el aviso, y el TOTAL las suma con los ajustes', () => {
    const dos = pendiente([
      ...LIBRO,
      gasto('g-n', '2026-12-18', 100, '2026-12-18T15:00:00+00:00'),
      {
        ...repo('aj', '2026-12-18', -10, '2026-12-18T16:00:00+00:00'),
        tipo: 'AJUSTE',
      },
      repo('r-p2', '2026-12-19', 1000, '2026-12-19T15:00:00+00:00'),
    ]).payload;
    expect(dos.filas.map((f) => f.tipo).slice(-4)).toEqual([
      'Reposición parcial',
      'Gasto en efectivo',
      'Ajuste',
      'Reposición parcial',
    ]);
    expect(dos.total_otros).toBe(1434);
    expect(dato(dos, 'Última reposición')).toBe(
      '19/12/2026 · $1,000.00 (parcial: quedaron $3,110.00 por reponer)',
    );
    expect(dos.totales.map((d) => [d.etiqueta, d.valor])).toEqual([
      ['Gastos del periodo', '15 gastos'],
      ['Saldo del libro al abrir el periodo', 4000],
      ['Por reponer que venía de antes', 0],
      ['Σ gastos del periodo', 4544],
      ['Reposiciones parciales del periodo', 1444],
      ['Reintegros / ajustes del periodo', -10],
      ['Saldo del libro hoy', 890],
      ['POR REPONER HOY', 3110],
    ]);
    expect(
      dos.totales.find(
        (d) => d.etiqueta === 'Reposiciones parciales del periodo',
      )?.nota,
    ).toBe('2 reposiciones · ya se entregaron: se restan de lo gastado');
    expect(dos.avisos[0]).toContain(
      'las reposiciones parciales aparecen como renglones y ya están restadas',
    );
  });
});

describe('lo que NO cambia', () => {
  it('con la última reposición completa, el Excel «Por reponer» sale idéntico al de siempre', () => {
    const entradas = [...HASTA_EL_25_NOV, ...CATORCE_GASTOS];
    const h = historialConSaldo(entradas, OPTS);
    const deSiempre = armarExcelCaja({
      modo: 'pendiente',
      fondo: FONDO,
      tramo: tramoDeReposicion(h, null)!,
      extras: new Map(),
      hoy: '2026-12-28',
      ahora: AHORA,
    });
    expect(pendiente(entradas)).toEqual(deSiempre);
    expect(deSiempre.payload.totales[0]).toEqual({
      etiqueta: 'Gastos pendientes',
      valor: '14 gastos',
    });
    expect(deSiempre.payload.avisos).toEqual([]);
  });

  it('el Excel de la PROPIA reposición de $444 ya listaba los 14 gastos y sigue igual', () => {
    const h = historialConSaldo(LIBRO, OPTS);
    const p = armarExcelCaja({
      modo: 'reposicion',
      fondo: FONDO,
      tramo: tramoDeReposicion(h, '5aee6f29')!,
      extras: new Map(),
      hoy: '2026-12-28',
      ahora: AHORA,
    }).payload;
    expect(p.filas).toHaveLength(14);
    expect(p.filas.some((f) => f.tipo === 'Reposición parcial')).toBe(false);
    const total = (etiqueta: string) =>
      p.totales.find((d) => d.etiqueta === etiqueta)?.valor;
    expect(total('Σ gastos del periodo')).toBe(4444);
    expect(total('Monto repuesto')).toBe(444);
    expect(total('Diferencia (repuesto − por reponer)')).toBe(-4000);
    expect(total('Por reponer después')).toBe(4000);
  });

  it('en modo reposición un tramo con parciales NO cambia de formato (solo lo pendiente lo usa)', () => {
    const h = historialConSaldo(LIBRO, OPTS);
    const tramo = tramoDeReposicion(h, '5aee6f29')!;
    const normal = armarExcelCaja({
      modo: 'reposicion',
      fondo: FONDO,
      tramo,
      extras: new Map(),
      hoy: '2026-12-28',
      ahora: AHORA,
    });
    const conLlaves = armarExcelCaja({
      modo: 'reposicion',
      fondo: FONDO,
      tramo: {
        ...tramo,
        reposiciones_parciales: [h[h.length - 1]],
        total_reposiciones_parciales: 444,
      },
      extras: new Map(),
      hoy: '2026-12-28',
      ahora: AHORA,
    });
    expect(conLlaves).toEqual(normal);
  });
});
