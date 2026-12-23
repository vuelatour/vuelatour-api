import {
  TIPO_CAMBIO_FONDO,
  historialConSaldo,
  tramoDeReposicion,
} from '../../common/caja-chica-saldo.util';
import {
  armarExcelCaja,
  tablaXlsxDeCaja,
  type EntradaLibroXlsx,
  type FondoXlsx,
} from './caja-chica-reposicion-xlsx';

/**
 * EL EXCEL CON UN CAMBIO DE FONDO (23-dic-2026, invariante 155). Marie:
 * «ahora no sé cómo me va a aparecer al descargar mi reporte para solicitar
 * reembolso, pues esos 2000 solo son de aumento de fondo y no de reembolso de
 * gastos». El aumento va en SU renglón y en SU línea de totales, aparte de
 * los gastos; un libro sin cambios de fondo sale idéntico al de siempre.
 */
const base = (
  id: string,
  fecha: string,
  hora: string,
): Omit<EntradaLibroXlsx, 'tipo' | 'origen' | 'monto'> => ({
  id,
  fecha,
  created_at: `${fecha}T${hora}:00+00:00`,
  notas: null,
  referencia: null,
  categoria: null,
  lugar: null,
  vuelo_folio: null,
  registrado_por_nombre: 'Mary Cruz',
  autorizado_por_nombre: null,
});
const gasto = (
  id: string,
  fecha: string,
  monto: number,
  hora = '12:00',
): EntradaLibroXlsx => ({
  ...base(id, fecha, hora),
  tipo: 'GASTO',
  origen: 'gasto',
  monto: -monto,
  categoria: 'TAXI',
});
const mov = (
  id: string,
  tipo: string,
  fecha: string,
  monto: number,
  hora = '15:00',
  extra: Partial<EntradaLibroXlsx> = {},
): EntradaLibroXlsx => ({
  ...base(id, fecha, hora),
  tipo,
  origen: 'caja',
  monto,
  ...extra,
});
const cambio = (
  id: string,
  fecha: string,
  antes: number,
  nuevo: number,
  hora: string,
  etiqueta: string,
  descripcion: string,
): EntradaLibroXlsx => ({
  ...base(id, fecha, hora),
  tipo: TIPO_CAMBIO_FONDO,
  origen: 'fondo',
  monto: 0,
  fondo_anterior: antes,
  fondo_nuevo: nuevo,
  etiqueta,
  descripcion,
});

const FONDO: FondoXlsx = {
  responsable: 'Gregorio Jurado',
  moneda: 'MXN',
  es_acumulada: false,
  monto_fondo: 7000,
  caja_madre: 'Mary Cruz',
};
const AHORA = new Date('2026-12-23T15:00:00Z');

/** Libro real de Gregorio: fondo de 5,000 a 7,000 el 21-dic. */
const LIBRO: EntradaLibroXlsx[] = [
  mov('r-ini', 'REPOSICION', '2026-12-10', 5000.3),
  gasto('g-1', '2026-12-15', 3975),
  gasto('g-2', '2026-12-21', 1000, '16:55'),
  mov('r-21', 'REPOSICION', '2026-12-21', 6975, '17:32'),
];
const CAMBIO = cambio(
  'c-greg',
  '2026-12-21',
  5000,
  7000,
  '17:31',
  'Aumento de fondo',
  'De $5,000.00 a $7,000.00',
);

const excel = (
  entradas: EntradaLibroXlsx[],
  repoId: string | null,
  montoFondo = 7000,
  avisosExtra?: string[],
) => {
  const h = historialConSaldo(entradas, { esAcumulada: false, montoFondo });
  const tramo = tramoDeReposicion(h, repoId)!;
  return armarExcelCaja({
    modo: repoId ? 'reposicion' : 'pendiente',
    fondo: { ...FONDO, monto_fondo: tramo.fondo_vigente ?? montoFondo },
    tramo,
    extras: new Map(),
    hoy: '2026-12-23',
    ahora: AHORA,
    avisosExtra,
  }).payload;
};
const total = (p: { totales: Array<{ etiqueta: string }> }, etiqueta: string) =>
  p.totales.find((t) => t.etiqueta === etiqueta) as
    | { etiqueta: string; valor: unknown; nota?: string }
    | undefined;

describe('Excel de la reposición con un aumento de fondo (caso Gregorio)', () => {
  const p = excel([...LIBRO, CAMBIO], 'r-21');

  it('el aumento es un renglón propio: sin gasto, sin reintegro, y sube lo por reponer', () => {
    expect(p.filas.map((f) => f.tipo)).toEqual([
      'Gasto en efectivo',
      'Gasto en efectivo',
      'Aumento de fondo',
    ]);
    expect(p.filas[2]).toEqual(
      expect.objectContaining({
        fecha: '2026-12-21',
        tipo: 'Aumento de fondo',
        categoria: '',
        descripcion: 'De $5,000.00 a $7,000.00',
        gasto: null,
        otro: null,
        capturo: 'Mary Cruz',
        saldo: 25.3,
        por_reponer: 6974.7,
        resaltar: false,
      }),
    );
    // La fila TOTAL de la tabla no cambia: solo gastos.
    expect(p.n_gastos).toBe(2);
    expect(p.total_gastos).toBe(4975);
    expect(p.total_otros).toBeNull();
  });

  it('los totales separan los $4,975 de gastos de los $2,000 del aumento', () => {
    expect(p.totales.map((t) => t.etiqueta)).toEqual([
      'Gastos del periodo',
      'Saldo del libro al abrir el periodo',
      'Por reponer que venía de antes',
      'Σ gastos del periodo',
      'Aumento de fondo en el periodo',
      'Por reponer antes de esta reposición',
      'Monto repuesto',
      'Diferencia (repuesto − por reponer)',
      'Saldo del libro antes',
      'Saldo del libro después',
      'Por reponer después',
    ]);
    expect(total(p, 'Por reponer que venía de antes')!.valor).toBe(0);
    expect(total(p, 'Σ gastos del periodo')!.valor).toBe(4975);
    expect(total(p, 'Aumento de fondo en el periodo')).toEqual({
      etiqueta: 'Aumento de fondo en el periodo',
      valor: 2000,
      nota: 'De $5,000.00 a $7,000.00 · no es reembolso de gastos',
    });
    expect(total(p, 'Por reponer antes de esta reposición')!.valor).toBe(
      6974.7,
    );
    expect(total(p, 'Monto repuesto')!.valor).toBe(6975);
    expect(total(p, 'Diferencia (repuesto − por reponer)')!.valor).toBe(0.3);
  });

  it('el encabezado dice el fondo que la caja tenía en ESE periodo', () => {
    const fondoDe = (q: typeof p) =>
      q.encabezado.find((d) => d.etiqueta === 'Monto del fondo')!.valor;
    expect(fondoDe(p)).toBe(7000);
    expect(fondoDe(excel([...LIBRO, CAMBIO], 'r-ini'))).toBe(5000);
  });

  it('SIN el renglón de la bitácora (lo que veía Marie): $1,999.70 «de antes» y ninguna línea de aumento', () => {
    const viejo = excel(LIBRO, 'r-21');
    expect(viejo.filas.map((f) => f.tipo)).toEqual([
      'Gasto en efectivo',
      'Gasto en efectivo',
    ]);
    expect(total(viejo, 'Por reponer que venía de antes')!.valor).toBe(1999.7);
    expect(total(viejo, 'Aumento de fondo en el periodo')).toBeUndefined();
    expect(
      total(viejo, 'Entregas / devoluciones por cambio de fondo o cierre'),
    ).toBeUndefined();
  });

  it('el respaldo genérico lleva el mismo renglón y la misma línea', () => {
    const t = tablaXlsxDeCaja(p);
    const texto = JSON.stringify(t);
    expect(texto).toContain('Aumento de fondo');
    expect(texto).toContain('no es reembolso de gastos');
  });
});

describe('aumento con la entrega registrada APARTE (flujo nuevo)', () => {
  const entradas: EntradaLibroXlsx[] = [
    mov('r-ini', 'REPOSICION', '2026-12-01', 4000),
    gasto('g-1', '2026-12-05', 1000),
    cambio(
      'c-1',
      '2026-12-10',
      4000,
      6000,
      '14:00',
      'Aumento de fondo',
      'De $4,000.00 a $6,000.00',
    ),
    mov('a-1', 'AJUSTE', '2026-12-10', 2000, '14:01', {
      cambio_fondo_id: 'c-1',
      etiqueta: 'Entrega del aumento de fondo',
      referencia: 'Aumento de fondo: de $4,000.00 a $6,000.00',
    }),
    mov('a-2', 'AJUSTE', '2026-12-11', -20, '15:00', {
      notas: 'faltante del conteo',
    }),
    gasto('g-2', '2026-12-12', 500),
  ];
  const p = excel(entradas, null, 6000);

  it('la entrega se pinta con su nombre y suma en la columna de ajustes', () => {
    expect(p.filas.map((f) => f.tipo)).toEqual([
      'Gasto en efectivo',
      'Aumento de fondo',
      'Entrega del aumento de fondo',
      'Ajuste',
      'Gasto en efectivo',
    ]);
    expect(p.filas[2]).toEqual(
      expect.objectContaining({
        otro: 2000,
        gasto: null,
        descripcion: 'Aumento de fondo: de $4,000.00 a $6,000.00',
      }),
    );
    expect(p.total_otros).toBe(1980);
  });

  it('totales: la entrega va aparte de los demás ajustes y las dos líneas suman el total', () => {
    const entrega = total(
      p,
      'Entregas / devoluciones por cambio de fondo o cierre',
    )!;
    const comunes = total(p, 'Reintegros / ajustes del periodo')!;
    expect(entrega).toEqual({
      etiqueta: 'Entregas / devoluciones por cambio de fondo o cierre',
      valor: 2000,
      nota: '1 movimiento · no es reembolso de gastos',
    });
    expect(comunes).toEqual({
      etiqueta: 'Reintegros / ajustes del periodo',
      valor: -20,
      nota: '1 movimiento',
    });
    expect((entrega.valor as number) + (comunes.valor as number)).toBe(
      p.total_otros,
    );
    expect(total(p, 'Σ gastos pendientes')!.valor).toBe(1500);
    expect(total(p, 'Aumento de fondo en el periodo')!.valor).toBe(2000);
    // Lo pendiente hoy = gastos + el faltante del conteo: el aumento ya se
    // entregó y no se vuelve a pedir.
    expect(total(p, 'POR REPONER HOY')!.valor).toBe(1520);
  });
});

describe('reducción de fondo y avisos de quien llama', () => {
  it('una reducción se nombra «Reducción de fondo» con su signo', () => {
    const p = excel(
      [
        mov('r-ini', 'REPOSICION', '2026-12-01', 6000),
        gasto('g-1', '2026-12-05', 2500),
        cambio(
          'c-1',
          '2026-12-10',
          6000,
          4000,
          '14:00',
          'Reducción de fondo',
          'De $6,000.00 a $4,000.00',
        ),
      ],
      null,
      4000,
    );
    expect(total(p, 'Reducción de fondo en el periodo')).toEqual({
      etiqueta: 'Reducción de fondo en el periodo',
      valor: -2000,
      nota: 'De $6,000.00 a $4,000.00 · no es reembolso de gastos',
    });
    expect(total(p, 'POR REPONER HOY')!.valor).toBe(500);
  });

  it('la caja MADRE recibe el aviso del cambio de fondo de su caja vinculada, en los dos modos', () => {
    const aviso =
      'El 21/12/2026 cambió el fondo de Gregorio Jurado: de $5,000.00 a $7,000.00 (aumento de fondo de $2,000.00). Esa parte de lo entregado a su caja no es reembolso de gastos.';
    const madre: EntradaLibroXlsx[] = [
      mov('r-1', 'REPOSICION', '2026-12-08', 22850),
      gasto('g-1', '2026-12-12', 300),
    ];
    expect(excel(madre, null, 40000, [aviso]).avisos).toEqual([aviso]);
    expect(excel(madre, 'r-1', 40000, [aviso]).avisos).toEqual([aviso]);
    expect(excel(madre, null, 40000).avisos).toEqual([]);
  });
});
