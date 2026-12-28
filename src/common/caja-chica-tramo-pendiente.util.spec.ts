import {
  TIPO_CAMBIO_FONDO,
  TOLERANCIA_CAJA_COMPLETA,
  historialConSaldo,
  tramoDeReposicion,
  tramoPendiente,
  type EntradaTramoLike,
  type OpcionesFondoCaja,
} from './caja-chica-saldo.util';

/**
 * LO PENDIENTE TRAS UNA REPOSICIÓN PARCIAL (28-dic-2026, invariante 156).
 * Pedido de la oficina con el Excel «Por reponer» de un piloto dado de baja:
 * «me dice que hay que reponerme esos 4000 pero no me arroja los gastos en
 * que gastó esos 4000 … me preguntan». La última reposición ($444) no dejó la
 * caja completa y el periodo abría en ella: 0 gastos.
 *
 * El libro de abajo es el REAL de esa caja (fondo fijo de $4,000 MXN, prod,
 * 28-dic-2026): reposiciones y gastos en efectivo con su fecha, monto y sello
 * de captura.
 */

type E = EntradaTramoLike;

const g = (id: string, fecha: string, monto: number, creado: string): E => ({
  id,
  tipo: 'GASTO',
  origen: 'gasto',
  fecha,
  monto: -monto,
  created_at: creado,
});
const r = (id: string, fecha: string, monto: number, creado: string): E => ({
  id,
  tipo: 'REPOSICION',
  origen: 'caja',
  fecha,
  monto,
  created_at: creado,
});
const mov = (
  id: string,
  tipo: 'REINTEGRO' | 'AJUSTE',
  fecha: string,
  efecto: number,
  creado: string,
): E => ({
  id,
  tipo,
  origen: 'caja',
  fecha,
  monto: efecto,
  created_at: creado,
});
const cambio = (
  id: string,
  fecha: string,
  antes: number,
  nuevo: number,
  creado: string,
): E => ({
  id,
  tipo: TIPO_CAMBIO_FONDO,
  origen: 'fondo',
  fecha,
  monto: 0,
  created_at: creado,
  fondo_anterior: antes,
  fondo_nuevo: nuevo,
});

const LIBRO_REAL: E[] = [
  g('85b91c5b', '2026-07-27', 300, '2026-07-27T12:31:57+00:00'),
  g('17554c20', '2026-07-27', 350, '2026-07-27T15:09:13+00:00'),
  g('c6d49b7f', '2026-07-27', 200, '2026-07-27T15:16:01+00:00'),
  g('8e8814d3', '2026-08-03', 50, '2026-08-04T15:00:36+00:00'),
  g('df1696a7', '2026-08-04', 150, '2026-08-04T19:13:08+00:00'),
  g('fabe015c', '2026-08-07', 150, '2026-08-07T22:59:45+00:00'),
  g('82a35bdf', '2026-08-07', 150, '2026-08-07T23:02:21+00:00'),
  g('cc2e907c', '2026-08-07', 250, '2026-08-07T23:02:37+00:00'),
  g('5667e928', '2026-08-10', 150, '2026-08-10T22:48:41+00:00'),
  // «se agregó el fondo completo y agregué los −1750 que tenían»
  r('301a1d11', '2026-08-14', 5750, '2026-08-14T17:55:14+00:00'),
  g('8077083c', '2026-08-14', 500, '2026-08-14T23:22:56+00:00'),
  g('0523a939', '2026-08-17', 250, '2026-08-17T17:39:11+00:00'),
  g('7a95d5cf', '2026-08-17', 50, '2026-08-17T18:55:40+00:00'),
  g('06696fea', '2026-08-17', 300, '2026-08-17T20:33:27+00:00'),
  g('80ceb3ab', '2026-08-17', 200, '2026-08-17T22:22:57+00:00'),
  g('d8bf2aa1', '2026-08-18', 50, '2026-08-18T14:19:43+00:00'),
  g('c8552446', '2026-08-18', 50, '2026-08-18T14:59:22+00:00'),
  g('670345ae', '2026-08-20', 100, '2026-08-20T15:34:56+00:00'),
  g('b139f25b', '2026-08-24', 718, '2026-08-25T01:01:33+00:00'),
  g('43422bd3', '2026-08-24', 280, '2026-08-25T07:53:47+00:00'),
  g('750ea524', '2026-08-26', 250, '2026-08-26T20:02:53+00:00'),
  g('57cc2c49', '2026-08-26', 200, '2026-08-26T20:03:09+00:00'),
  g('77f15b71', '2026-08-28', 350, '2026-08-28T13:22:29+00:00'),
  g('ca1e262d', '2026-08-28', 50, '2026-08-29T18:00:21+00:00'),
  g('10d89c73', '2026-08-28', 400, '2026-08-29T21:16:49+00:00'),
  r('cef1798a', '2026-08-31', 3750, '2026-08-31T20:23:04+00:00'),
  g('7675ee1b', '2026-09-02', 350, '2026-09-02T21:35:02+00:00'),
  g('82225db3', '2026-09-02', 300, '2026-09-02T21:35:32+00:00'),
  g('a7a5733c', '2026-09-02', 100, '2026-09-02T22:44:59+00:00'),
  g('2500a6b1', '2026-09-02', 718, '2026-09-03T01:03:09+00:00'),
  g('7450e33d', '2026-09-02', 130, '2026-09-03T01:03:27+00:00'),
  g('3efb5543', '2026-09-02', 100, '2026-09-03T01:03:43+00:00'),
  g('ebb8c6d7', '2026-09-02', 400, '2026-09-03T05:29:02+00:00'),
  g('445fe8ac', '2026-09-02', 200, '2026-09-03T15:06:32+00:00'),
  g('de412088', '2026-09-04', 100, '2026-09-04T19:20:00+00:00'),
  g('471cb625', '2026-09-06', 150, '2026-09-07T02:26:19+00:00'),
  g('ad0a41a4', '2026-09-10', 400, '2026-09-10T16:02:34+00:00'),
  // Del 14-sep pero capturado el 30-sep, DESPUÉS de la reposición del 21-sep:
  // por fecha cae antes de ella y la deja $50 corta.
  g('40d46b04', '2026-09-14', 50, '2026-09-30T15:10:47+00:00'),
  g('41981bc1', '2026-09-15', 310, '2026-09-15T20:31:38+00:00'),
  g('f2a89522', '2026-09-18', 200, '2026-09-18T21:06:24+00:00'),
  g('eed6dabc', '2026-09-18', 200, '2026-09-18T21:27:13+00:00'),
  r('b57c7227', '2026-09-21', 3656, '2026-09-21T19:22:53+00:00'),
  g('9771fc8e', '2026-10-06', 1000, '2026-10-06T17:33:43+00:00'),
  g('801276f9', '2026-10-18', 50, '2026-10-18T16:43:33+00:00'),
  r('11347d65', '2026-10-19', 1100, '2026-10-19T18:15:41+00:00'),
  g('7e67206e', '2026-11-22', 50, '2026-11-22T19:32:35+00:00'),
  g('c58e3447', '2026-11-22', 200, '2026-11-22T19:33:02+00:00'),
  g('7de9157c', '2026-11-22', 1000, '2026-11-23T23:20:35+00:00'),
  r('ddd91e53', '2026-11-25', 1250, '2026-11-25T18:47:17+00:00'),
  g('b493972e', '2026-11-30', 250, '2026-12-01T01:43:57+00:00'),
  g('db7fb12a', '2026-11-30', 280, '2026-12-01T01:44:11+00:00'),
  g('8ee37050', '2026-11-30', 220, '2026-12-01T01:44:46+00:00'),
  g('9e0245bc', '2026-11-30', 280, '2026-12-01T01:45:05+00:00'),
  g('76663e69', '2026-11-30', 315, '2026-12-01T01:45:25+00:00'),
  g('0da75a22', '2026-12-01', 240, '2026-12-01T18:15:38+00:00'),
  g('d4ed66ba', '2026-12-01', 230, '2026-12-02T02:08:23+00:00'),
  g('1465e47b', '2026-12-01', 140, '2026-12-02T02:09:31+00:00'),
  g('b83a56fa', '2026-12-01', 289, '2026-12-02T02:10:00+00:00'),
  g('3f4b961c', '2026-12-07', 100, '2026-12-07T20:25:13+00:00'),
  g('767e8a66', '2026-12-07', 1000, '2026-12-07T23:31:37+00:00'),
  g('81fbd86d', '2026-12-13', 400, '2026-12-13T21:18:51+00:00'),
  g('7efbe83b', '2026-12-14', 300, '2026-12-14T23:01:03+00:00'),
  g('b79d3f25', '2026-12-15', 400, '2026-12-15T22:05:31+00:00'),
  // «reembolso negativo 444 gastos»: solo lo que puso de su bolsa.
  r('5aee6f29', '2026-12-16', 444, '2026-12-16T19:33:49+00:00'),
];

const FONDO_4000: OpcionesFondoCaja = { esAcumulada: false, montoFondo: 4000 };
const libro = (entradas: E[], opts = FONDO_4000) =>
  historialConSaldo(entradas, opts);
/** El libro real tal como estaba ANTES de capturar la entrada `id`. */
const hasta = (id: string): E[] =>
  LIBRO_REAL.slice(
    0,
    LIBRO_REAL.findIndex((e) => e.id === id),
  );
const ids = (xs: Array<{ id: string }>) => xs.map((x) => x.id);

describe('tramoPendiente — el caso real: $4,444 gastados, $444 repuestos, $4,000 por reponer', () => {
  const h = libro(LIBRO_REAL);

  it('el hueco: el tramo de siempre abre en la reposición de $444 y no trae ni un gasto', () => {
    const t = tramoDeReposicion(h, null)!;
    expect(t.anterior?.id).toBe('5aee6f29');
    expect(t.gastos).toEqual([]);
    expect(t.por_reponer_inicio).toBe(4000);
    expect(t.por_reponer_antes).toBe(4000);
  });

  it('lo pendiente abre en la última reposición que dejó la caja completa (25-nov)', () => {
    const t = tramoPendiente(h);
    expect(t.reposicion).toBeNull();
    expect(t.anterior?.id).toBe('ddd91e53');
    expect(t.anterior?.fecha).toBe('2026-11-25');
    expect(t.saldo_inicio).toBe(4000);
    expect(t.por_reponer_inicio).toBe(0);
  });

  it('lista los 14 gastos en que se fue el fondo: $4,444.00, del 30-nov al 15-dic', () => {
    const t = tramoPendiente(h);
    expect(t.gastos).toHaveLength(14);
    expect(t.total_gastos).toBe(4444);
    expect(t.periodo_desde).toBe('2026-11-30');
    expect(t.periodo_hasta).toBe('2026-12-15');
    expect(ids(t.gastos)[0]).toBe('b493972e');
    expect(ids(t.gastos)[13]).toBe('b79d3f25');
  });

  it('la reposición de $444 viaja como PARCIAL: es renglón del periodo, no «otro movimiento»', () => {
    const t = tramoPendiente(h);
    expect(ids(t.reposiciones_parciales ?? [])).toEqual(['5aee6f29']);
    expect(t.total_reposiciones_parciales).toBe(444);
    expect(t.otros).toEqual([]);
    expect(t.total_otros).toBe(0);
    // Orden del libro: los 14 gastos y, al final, la parcial.
    expect(t.entradas).toHaveLength(15);
    expect(t.entradas[14].id).toBe('5aee6f29');
    expect(t.entradas[14].por_reponer).toBe(4000);
  });

  it('las cifras de HOY son las del libro (no se recalculan) y la cuenta cierra a la vista', () => {
    const t = tramoPendiente(h);
    const base = tramoDeReposicion(h, null)!;
    expect(t.saldo_antes).toBe(base.saldo_antes);
    expect(t.por_reponer_antes).toBe(base.por_reponer_antes);
    expect(t.saldo_antes).toBe(0);
    expect(t.por_reponer_antes).toBe(4000);
    // saldo al abrir − gastos + parciales + otros = saldo de hoy
    expect(
      t.saldo_inicio -
        t.total_gastos +
        (t.total_reposiciones_parciales ?? 0) +
        t.total_otros,
    ).toBe(t.saldo_antes);
    // por reponer: lo que venía + gastos − parciales = por reponer hoy
    expect(
      t.por_reponer_inicio +
        t.total_gastos -
        (t.total_reposiciones_parciales ?? 0),
    ).toBe(t.por_reponer_antes);
  });
});

describe('tramoPendiente — cuándo NO cambia nada (devuelve el tramo de siempre)', () => {
  const igualQueSiempre = (entradas: E[], opts = FONDO_4000) => {
    const h = libro(entradas, opts);
    const t = tramoPendiente(h);
    expect(t).toEqual(tramoDeReposicion(h, null));
    expect('reposiciones_parciales' in t).toBe(false);
    expect('total_reposiciones_parciales' in t).toBe(false);
    return t;
  };

  it('la última reposición dejó la caja completa (25-nov, antes de los 14 gastos)', () => {
    igualQueSiempre(hasta('b493972e'));
    // Y con gastos después de ella: lo pendiente es solo lo posterior.
    const t = igualQueSiempre(hasta('5aee6f29'));
    expect(t.gastos).toHaveLength(14);
    expect(t.anterior?.id).toBe('ddd91e53');
  });

  it('una reposición que se pasó $2 (31-ago: saldo 4,002) también es completa', () => {
    const t = igualQueSiempre(hasta('b57c7227'));
    expect(t.anterior?.id).toBe('cef1798a');
    expect(t.saldo_inicio).toBe(4002);
  });

  it('libro sin ninguna reposición', () => {
    igualQueSiempre(hasta('301a1d11'));
    igualQueSiempre([]);
  });

  it('tras la parcial, OTRA reposición completa la caja', () => {
    igualQueSiempre([
      ...LIBRO_REAL,
      r('r-fin', '2026-12-20', 4000, '2026-12-20T15:00:00+00:00'),
    ]);
  });

  it('tras la parcial, un AJUSTE la completa (la entrega de un aumento de fondo)', () => {
    const t = igualQueSiempre([
      ...LIBRO_REAL,
      mov('aj', 'AJUSTE', '2026-12-20', 4000, '2026-12-20T15:00:00+00:00'),
      g('g-post', '2026-12-21', 100, '2026-12-21T15:00:00+00:00'),
    ]);
    expect(ids(t.gastos)).toEqual(['g-post']);
  });

  it('ninguna reposición dejó la caja completa (primera entrega a medias): no se amplía al inicio del libro', () => {
    igualQueSiempre(
      [
        r('ini', '2026-10-01', 3000, '2026-10-01T15:00:00+00:00'),
        g('a', '2026-10-05', 500, '2026-10-05T15:00:00+00:00'),
        r('r1', '2026-10-10', 300, '2026-10-10T15:00:00+00:00'),
      ],
      { esAcumulada: false, montoFondo: 5000 },
    );
  });

  it('tolerancia de $1: una reposición redondeada a pesos no es parcial', () => {
    expect(TOLERANCIA_CAJA_COMPLETA).toBe(1);
    const con = (repuesto: number) => [
      r('ini', '2026-10-01', 4000, '2026-10-01T15:00:00+00:00'),
      g('a', '2026-10-05', 500.7, '2026-10-05T15:00:00+00:00'),
      r('r1', '2026-10-10', repuesto, '2026-10-10T15:00:00+00:00'),
    ];
    // Quedan $0.70 ⇒ completa.
    igualQueSiempre(con(500));
    // Queda $1.00 exacto ⇒ completa.
    igualQueSiempre(con(499.7));
    // Quedan $1.01 ⇒ parcial: se amplía a la entrega completa.
    const h = libro(con(499.69));
    const t = tramoPendiente(h);
    expect(t.anterior?.id).toBe('ini');
    expect(ids(t.gastos)).toEqual(['a']);
    expect(ids(t.reposiciones_parciales ?? [])).toEqual(['r1']);
  });
});

describe('tramoPendiente — con el aumento de fondo (libro de otra caja, 21/28-dic)', () => {
  // Fondo 5,000 → 7,000 con su entrega aparte (AJUSTE +2,000 fechado el
  // 21-dic y capturado el 28-dic), más una reducción y un aumento sin
  // efectivo el 28-dic. Hoy el fondo es de 7,000.
  const HOY_7000 = { esAcumulada: false, montoFondo: 7000 };
  const libroConAumento = (cambioAntesDeLaReposicion: boolean): E[] => [
    r('r-ini', '2026-12-01', 5000.3, '2026-12-01T15:00:00+00:00'),
    g('g-1', '2026-12-15', 4975, '2026-12-15T15:00:00+00:00'),
    r('r-21', '2026-12-21', 4975, '2026-12-21T16:00:00+00:00'),
    cambio(
      'c-sube',
      '2026-12-21',
      5000,
      7000,
      cambioAntesDeLaReposicion
        ? '2026-12-21T15:59:00+00:00'
        : '2026-12-21T17:32:19+00:00',
    ),
    mov('aj-2000', 'AJUSTE', '2026-12-21', 2000, '2026-12-28T15:27:00+00:00'),
    g('g-2', '2026-12-22', 4920, '2026-12-22T15:00:00+00:00'),
    cambio('c-baja', '2026-12-28', 7000, 5000, '2026-12-28T15:10:00+00:00'),
    cambio('c-sube2', '2026-12-28', 5000, 7000, '2026-12-28T15:27:00+00:00'),
  ];

  it.each([
    ['el cambio de fondo va DESPUÉS de la reposición', false],
    ['el cambio de fondo va ANTES de la reposición', true],
  ])('%s: lo pendiente no cambia', (_nombre, antes) => {
    const h = libro(libroConAumento(antes), HOY_7000);
    const t = tramoPendiente(h);
    expect(t).toEqual(tramoDeReposicion(h, null));
    expect(ids(t.gastos)).toEqual(['g-2']);
    expect(t.por_reponer_antes).toBe(4919.7);
  });
});

describe('tramoPendiente — otras formas de arrastre', () => {
  it('el mismo libro el 18-oct: la reposición del 21-sep quedó $50 corta por un gasto capturado después', () => {
    const h = libro(hasta('11347d65'));
    expect(tramoDeReposicion(h, null)!.por_reponer_inicio).toBe(50);
    const t = tramoPendiente(h);
    // Abre en la del 31-ago (completa) y explica los $1,100 que se pidieron.
    expect(t.anterior?.id).toBe('cef1798a');
    expect(ids(t.reposiciones_parciales ?? [])).toEqual(['b57c7227']);
    expect(t.total_reposiciones_parciales).toBe(3656);
    expect(t.total_gastos).toBe(4758);
    expect(t.por_reponer_antes).toBe(1100);
    expect(ids(t.gastos)).toContain('40d46b04');
    expect(
      t.saldo_inicio - t.total_gastos + (t.total_reposiciones_parciales ?? 0),
    ).toBe(t.saldo_antes);
  });

  it('parcial + gastos nuevos + un reintegro: todo en el orden del libro', () => {
    const h = libro([
      ...LIBRO_REAL,
      g('g-n1', '2026-12-18', 60, '2026-12-18T15:00:00+00:00'),
      mov('ri', 'REINTEGRO', '2026-12-19', -10, '2026-12-19T15:00:00+00:00'),
    ]);
    const t = tramoPendiente(h);
    expect(t.anterior?.id).toBe('ddd91e53');
    expect(t.gastos).toHaveLength(15);
    expect(t.total_gastos).toBe(4504);
    expect(ids(t.otros)).toEqual(['ri']);
    expect(t.total_otros).toBe(-10);
    expect(ids(t.entradas).slice(-3)).toEqual(['5aee6f29', 'g-n1', 'ri']);
    expect(t.periodo_hasta).toBe('2026-12-18');
    expect(t.saldo_antes).toBe(-70);
    expect(t.por_reponer_antes).toBe(4070);
  });

  it('dos parciales seguidas: las dos son renglones y se suman aparte', () => {
    const h = libro([
      ...LIBRO_REAL,
      g('g-n1', '2026-12-18', 100, '2026-12-18T15:00:00+00:00'),
      r('r-p2', '2026-12-19', 1000, '2026-12-19T15:00:00+00:00'),
    ]);
    const t = tramoPendiente(h);
    expect(t.anterior?.id).toBe('ddd91e53');
    expect(ids(t.reposiciones_parciales ?? [])).toEqual(['5aee6f29', 'r-p2']);
    expect(t.total_reposiciones_parciales).toBe(1444);
    expect(t.por_reponer_antes).toBe(3100);
  });

  it('caja ACUMULADA (se repone lo gastado): misma regla', () => {
    const acumulada = { esAcumulada: true, montoFondo: null };
    const h = libro(
      [
        g('a', '2026-10-01', 300, '2026-10-01T15:00:00+00:00'),
        r('r1', '2026-10-05', 300, '2026-10-05T15:00:00+00:00'),
        g('b', '2026-10-06', 500, '2026-10-06T15:00:00+00:00'),
        g('c', '2026-10-07', 200, '2026-10-07T15:00:00+00:00'),
        r('r2', '2026-10-10', 400, '2026-10-10T15:00:00+00:00'),
      ],
      acumulada,
    );
    const t = tramoPendiente(h);
    expect(t.anterior?.id).toBe('r1');
    expect(ids(t.gastos)).toEqual(['b', 'c']);
    expect(t.total_gastos).toBe(700);
    expect(t.total_reposiciones_parciales).toBe(400);
    expect(t.por_reponer_antes).toBe(300);
  });

  it('un cambio de fondo dentro del periodo ampliado viaja en `cambios_fondo`', () => {
    const h = libro(
      [
        ...LIBRO_REAL,
        cambio('c1', '2026-12-18', 4000, 5000, '2026-12-18T15:00:00+00:00'),
      ],
      { esAcumulada: false, montoFondo: 5000 },
    );
    const t = tramoPendiente(h);
    expect(t.anterior?.id).toBe('ddd91e53');
    expect(ids(t.cambios_fondo)).toEqual(['c1']);
    expect(t.total_cambio_fondo).toBe(1000);
    expect(t.fondo_vigente).toBe(5000);
    expect(t.por_reponer_antes).toBe(5000);
  });
});
