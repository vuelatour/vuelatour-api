import {
  CONCEPTO_CAJA,
  MOTIVO_CAMBIO_MONTO,
  MOTIVO_CIERRE,
  MOTIVO_REAPERTURA,
  TIPO_CAMBIO_FONDO,
  deltaCambioFondo,
  etiquetaAjusteDeFondo,
  etiquetaCambioFondo,
  historialConSaldo,
  tramoDeReposicion,
  type EntradaTramoLike,
} from './caja-chica-saldo.util';
import {
  efectoHijaEnFondoPropio,
  resumenCajaMadre,
  type EventoFondoMadre,
  type HijaResumen,
} from './caja-chica-madre.util';

/**
 * CAMBIO DE FONDO, CIERRE Y REAPERTURA DE UNA CAJA (23-dic-2026, invariante
 * 155). Dos reportes de Marie (caja madre) del mismo día:
 *
 *  1. «para aumento de fondo […] me metí en editar y coloqué ahí más fondo
 *     para un piloto, pero al momento de saldo actual no cuadraba […] le tuve
 *     que poner en reposición 2000 más […] ahora no sé cómo me va a aparecer
 *     al descargar mi reporte […] esos 2000 solo son de aumento de fondo y no
 *     de reembolso de gastos». Caso real: Gregorio Jurado, fondo de $5,000 a
 *     $7,000 el 21-dic, reposición de $6,975 = $4,975 de gastos + $2,000.
 *  2. «ya se dio de baja un piloto, pero este piloto gastó todo su fondo en
 *     efectivo […] si le doy reembolsar en mi caja, se me va a mover todo».
 *     Caso real: Alexander Saab, fondo de $4,000, saldo $0.00.
 *
 * Aquí se congela la aritmética PURA: el libro con el fondo vigente de cada
 * renglón y el cuadre de la caja madre anclado al fondo propio con que
 * arrancó el periodo.
 */
type E = EntradaTramoLike & { cambio_fondo_id?: string | null };

const gasto = (
  id: string,
  fecha: string,
  monto: number,
  hora = '12:00',
): E => ({
  id,
  tipo: 'GASTO',
  origen: 'gasto',
  fecha,
  monto: -monto,
  created_at: `${fecha}T${hora}:00+00:00`,
});
const mov = (
  id: string,
  tipo: 'REPOSICION' | 'REINTEGRO' | 'AJUSTE',
  fecha: string,
  efecto: number,
  hora = '15:00',
  extra: Partial<E> = {},
): E => ({
  id,
  tipo,
  origen: 'caja',
  fecha,
  monto: efecto,
  created_at: `${fecha}T${hora}:00+00:00`,
  ...extra,
});
const cambio = (
  id: string,
  fecha: string,
  antes: number | null,
  nuevo: number | null,
  hora = '14:00',
): E => ({
  id,
  tipo: TIPO_CAMBIO_FONDO,
  origen: 'fondo',
  fecha,
  monto: 0,
  created_at: `${fecha}T${hora}:00+00:00`,
  fondo_anterior: antes,
  fondo_nuevo: nuevo,
});

/** Libro de Gregorio (montos reales; fechas de las dos últimas filas reales). */
const LIBRO_GREGORIO: E[] = [
  mov('r-ini', 'REPOSICION', '2026-12-10', 5000.3),
  gasto('g-1', '2026-12-15', 3975),
  // Capturado 11:55; el fondo se cambió y la reposición se registró 12:32.
  gasto('g-2', '2026-12-21', 1000, '16:55'),
  mov('r-21', 'REPOSICION', '2026-12-21', 6975, '17:32'),
];
/** El renglón que siembra la migración: un segundo antes de la reposición. */
const CAMBIO_GREGORIO = cambio('c-greg', '2026-12-21', 5000, 7000, '17:31');

describe('libro con cambios de fondo: cada renglón usa el fondo que tenía', () => {
  it('SIN bitácora el libro es el de siempre: ni una llave nueva por renglón', () => {
    const h = historialConSaldo(LIBRO_GREGORIO, {
      esAcumulada: false,
      montoFondo: 7000,
    });
    for (const fila of h) {
      expect(Object.keys(fila)).not.toContain('fondo_vigente');
    }
    // El defecto que vio Marie: con el fondo de HOY (7,000) todo el pasado
    // se recalcula y el Excel dice que «venían» $1,999.70 de antes.
    expect(h.map((f) => f.por_reponer)).toEqual([1999.7, 5974.7, 6974.7, 0]);
    const t = tramoDeReposicion(h, 'r-21')!;
    expect(t.por_reponer_inicio).toBe(1999.7);
    expect(t.cambios_fondo).toEqual([]);
    expect(t.total_cambio_fondo).toBe(0);
    expect(Object.keys(t)).not.toContain('fondo_vigente');
  });

  it('caso Gregorio: el aumento de $2,000 va en SU renglón, aparte de los $4,975 de gastos', () => {
    const h = historialConSaldo([...LIBRO_GREGORIO, CAMBIO_GREGORIO], {
      esAcumulada: false,
      montoFondo: 7000,
    });
    expect(h.map((f) => f.id)).toEqual([
      'r-ini',
      'g-1',
      'g-2',
      'c-greg',
      'r-21',
    ]);
    expect(h.map((f) => f.fondo_vigente)).toEqual([
      5000, 5000, 5000, 7000, 7000,
    ]);
    expect(h.map((f) => f.saldo)).toEqual([5000.3, 1025.3, 25.3, 25.3, 7000.3]);
    // Con su fondo de 5,000 no «venía» nada de antes; el cambio sube lo por
    // reponer en 2,000 sin mover un peso.
    expect(h.map((f) => f.por_reponer)).toEqual([0, 3974.7, 4974.7, 6974.7, 0]);

    const t = tramoDeReposicion(h, 'r-21')!;
    expect(t.saldo_inicio).toBe(5000.3);
    expect(t.por_reponer_inicio).toBe(0);
    expect(t.total_gastos).toBe(4975);
    expect(t.cambios_fondo.map((c) => c.id)).toEqual(['c-greg']);
    expect(t.total_cambio_fondo).toBe(2000);
    expect(t.otros).toEqual([]);
    expect(t.por_reponer_antes).toBe(6974.7);
    expect(t.monto_repuesto).toBe(6975);
    expect(t.diferencia).toBe(0.3);
    expect(t.fondo_vigente).toBe(7000);
  });

  it('una reposición ANTERIOR al cambio conserva el fondo que tenía', () => {
    const h = historialConSaldo([...LIBRO_GREGORIO, CAMBIO_GREGORIO], {
      esAcumulada: false,
      montoFondo: 7000,
    });
    const t = tramoDeReposicion(h, 'r-ini')!;
    expect(t.fondo_vigente).toBe(5000);
    expect(t.total_cambio_fondo).toBe(0);
  });

  it('aumento con la entrega registrada APARTE: lo por reponer queda en los gastos', () => {
    const h = historialConSaldo(
      [
        mov('r-ini', 'REPOSICION', '2026-12-01', 4000),
        gasto('g-1', '2026-12-05', 1000),
        cambio('c-1', '2026-12-10', 4000, 6000, '14:00'),
        mov('a-1', 'AJUSTE', '2026-12-10', 2000, '14:01', {
          cambio_fondo_id: 'c-1',
        }),
        gasto('g-2', '2026-12-12', 500),
      ],
      { esAcumulada: false, montoFondo: 6000 },
    );
    expect(h.map((f) => f.por_reponer)).toEqual([0, 1000, 3000, 1000, 1500]);
    const t = tramoDeReposicion(h, null)!;
    expect(t.total_gastos).toBe(1500);
    expect(t.total_cambio_fondo).toBe(2000);
    expect(t.otros.map((o) => o.id)).toEqual(['a-1']);
    expect(t.total_otros).toBe(2000);
    // Lo pendiente HOY = solo los gastos: el aumento ya se entregó.
    expect(t.por_reponer_antes).toBe(1500);
    expect(t.fondo_vigente).toBe(6000);
  });

  it('reducción de fondo: baja lo por reponer y se nombra como tal', () => {
    const h = historialConSaldo(
      [
        mov('r-ini', 'REPOSICION', '2026-12-01', 6000),
        gasto('g-1', '2026-12-05', 2500),
        cambio('c-1', '2026-12-10', 6000, 4000),
      ],
      { esAcumulada: false, montoFondo: 4000 },
    );
    expect(h.map((f) => f.por_reponer)).toEqual([0, 2500, 500]);
    expect(tramoDeReposicion(h, null)!.total_cambio_fondo).toBe(-2000);
  });

  it('dos cambios seguidos: el fondo vigente se encadena hacia atrás desde el de hoy', () => {
    const h = historialConSaldo(
      [
        mov('r-ini', 'REPOSICION', '2026-11-01', 3000),
        cambio('c-1', '2026-11-10', 3000, 5000),
        gasto('g-1', '2026-11-12', 100),
        cambio('c-2', '2026-11-20', 5000, 4500),
        gasto('g-2', '2026-11-22', 50),
      ],
      { esAcumulada: false, montoFondo: 4500 },
    );
    expect(h.map((f) => f.fondo_vigente)).toEqual([
      3000, 5000, 5000, 4500, 4500,
    ]);
    expect(h.map((f) => f.por_reponer)).toEqual([0, 2000, 2100, 1600, 1650]);
  });

  it('caja ACUMULADA: el cambio de fondo no toca lo por reponer', () => {
    const h = historialConSaldo(
      [
        gasto('g-1', '2026-12-05', 300),
        cambio('c-1', '2026-12-10', 2000, 3000),
      ],
      { esAcumulada: true, montoFondo: 3000 },
    );
    expect(h.map((f) => f.por_reponer)).toEqual([300, 300]);
  });

  it('nombres: del cambio y del efectivo que lo acompaña', () => {
    expect(CONCEPTO_CAJA[TIPO_CAMBIO_FONDO]).toBe('Cambio de fondo');
    expect(
      deltaCambioFondo({ fondo_anterior: '5000.00', fondo_nuevo: 7000 }),
    ).toBe(2000);
    expect(deltaCambioFondo({ fondo_anterior: null, fondo_nuevo: 3000 })).toBe(
      3000,
    );
    expect(
      etiquetaCambioFondo({ fondo_anterior: 5000, fondo_nuevo: 7000 }),
    ).toBe('Aumento de fondo');
    expect(
      etiquetaCambioFondo({ fondo_anterior: 7000, fondo_nuevo: 5000 }),
    ).toBe('Reducción de fondo');
    expect(
      etiquetaCambioFondo({ fondo_anterior: null, fondo_nuevo: 5000 }),
    ).toBe('Fondo asignado');
    expect(
      etiquetaCambioFondo({ fondo_anterior: 5000, fondo_nuevo: null }),
    ).toBe('Fondo sin monto fijo');
    // En la caja que cambió…
    expect(etiquetaAjusteDeFondo(MOTIVO_CAMBIO_MONTO, 2000, false)).toBe(
      'Entrega del aumento de fondo',
    );
    expect(etiquetaAjusteDeFondo(MOTIVO_CAMBIO_MONTO, -2000, false)).toBe(
      'Devolución por reducción de fondo',
    );
    // …y en su caja madre (el espejo lleva el signo contrario).
    expect(etiquetaAjusteDeFondo(MOTIVO_CAMBIO_MONTO, -2000, true)).toBe(
      'Entrega por aumento de fondo',
    );
    expect(etiquetaAjusteDeFondo(MOTIVO_CAMBIO_MONTO, 2000, true)).toBe(
      'Devolución por reducción de fondo',
    );
    expect(etiquetaAjusteDeFondo(MOTIVO_CIERRE, -350, false)).toBe(
      'Devolución por cierre de caja',
    );
    expect(etiquetaAjusteDeFondo(MOTIVO_CIERRE, 350, true)).toBe(
      'Devolución por cierre de caja',
    );
  });
});

// ---------------------------------------------------------------------------
// CAJA MADRE: «se me va a mover todo»
// ---------------------------------------------------------------------------

const hija = (
  monto_fondo: number | null,
  saldo_libro: number,
  por_reponer: number,
  pendientes = { n: 0, total: 0 },
): HijaResumen => ({
  monto_fondo,
  saldo_libro,
  por_reponer,
  gastos_pendientes: pendientes,
});
const evento = (
  motivo: string,
  fecha: string,
  antes: number | null,
  nuevo: number | null,
  hora = '14:00',
): EventoFondoMadre => ({
  motivo,
  fecha,
  created_at: `${fecha}T${hora}:00+00:00`,
  monto_anterior: antes,
  monto_nuevo: nuevo,
});

/**
 * Libro de la caja madre (forma del de Mary): fondo de 40,000; su última
 * reposición el 8-dic; desde entonces un gasto propio y dos entregas.
 */
const ESPEJOS = new Set(['e-saab', 'e-greg', 'e-aumento', 'e-devolucion']);
const esEspejo = (id: string) => ESPEJOS.has(id);
const MADRE_BASE: E[] = [
  mov('m-ini', 'REPOSICION', '2026-11-01', 23500),
  gasto('m-g0', '2026-11-20', 22850),
  mov('m-r8', 'REPOSICION', '2026-12-08', 22850),
  gasto('m-g1', '2026-12-12', 14246.12),
  mov('e-saab', 'REINTEGRO', '2026-12-16', -444),
];
const libroMadre = (extra: E[] = [], montoFondo = 40000) =>
  historialConSaldo([...MADRE_BASE, ...extra], {
    esAcumulada: false,
    montoFondo,
  });
// Saab (4,000, saldo 0), Gregorio (5,000 completo) y otras por 5,500.
const SAAB = hija(4000, 0, 4000, { n: 6, total: 4000 });
const GREG_5K = hija(5000, 5000, 0);
const OTRAS = hija(5500, 5500, 0);

describe('caja madre: el efectivo esperado se ancla al fondo propio del periodo', () => {
  const antes = resumenCajaMadre({
    montoFondo: 40000,
    historial: libroMadre(),
    esEspejo,
    hijas: [SAAB, GREG_5K, OTRAS],
  });

  it('punto de partida: fondo propio 25,500 y la diferencia que ya traía', () => {
    expect(antes.asignado_colaboradores).toBe(14500);
    expect(antes.fondo_propio).toBe(25500);
    expect(antes.cambio_fondo_propio).toBe(0);
    expect(antes.efectivo_libro).toBe(8809.88);
    expect(antes.efectivo_esperado).toBe(10809.88);
    expect(antes.diferencia).toBe(-2000);
  });

  it('CERRAR la caja de Saab (saldo $0): sus $4,000 pasan a «para solicitar» y el cuadre NO brinca', () => {
    const r = resumenCajaMadre({
      montoFondo: 40000,
      historial: libroMadre(),
      esEspejo,
      // La caja cerrada ya no es una caja que fondea.
      hijas: [GREG_5K, OTRAS],
      eventosHijas: [evento(MOTIVO_CIERRE, '2026-12-23', 4000, null)],
    });
    expect(r.asignado_colaboradores).toBe(10500);
    expect(r.fondo_propio).toBe(29500);
    expect(r.cambio_fondo_propio).toBe(4000);
    // Lo que deja de estar «pendiente de colaboradores» se pide a la empresa.
    expect(r.pendiente_colaboradores).toBe(
      antes.pendiente_colaboradores - 4000,
    );
    expect(r.por_solicitar).toBe((antes.por_solicitar ?? 0) + 4000);
    // No salió ni entró un peso: mismo libro, mismo esperado, misma diferencia.
    expect(r.efectivo_libro).toBe(antes.efectivo_libro);
    expect(r.efectivo_esperado).toBe(antes.efectivo_esperado);
    expect(r.diferencia).toBe(antes.diferencia);
  });

  it('sin el ancla (bitácora omitida) el mismo cierre movía la diferencia en $4,000', () => {
    const r = resumenCajaMadre({
      montoFondo: 40000,
      historial: libroMadre(),
      esEspejo,
      hijas: [GREG_5K, OTRAS],
    });
    expect(r.diferencia).toBe((antes.diferencia ?? 0) - 4000);
  });

  it('un cierre ANTERIOR a la última reposición de la madre ya no cuenta', () => {
    const r = resumenCajaMadre({
      montoFondo: 40000,
      historial: libroMadre(),
      esEspejo,
      hijas: [GREG_5K, OTRAS],
      eventosHijas: [evento(MOTIVO_CIERRE, '2026-12-01', 4000, null)],
    });
    expect(r.cambio_fondo_propio).toBe(0);
  });

  it('caso Gregorio: aumento de $2,000 entregado DENTRO de la reposición de $6,975', () => {
    const libro = libroMadre([mov('e-greg', 'REINTEGRO', '2026-12-21', -6975)]);
    // Antes de editar el fondo: la reposición de $4,975 habría cuadrado.
    const sinAumento = resumenCajaMadre({
      montoFondo: 40000,
      historial: libroMadre([mov('e-greg', 'REINTEGRO', '2026-12-21', -4975)]),
      esEspejo,
      hijas: [SAAB, GREG_5K, OTRAS],
    });
    const r = resumenCajaMadre({
      montoFondo: 40000,
      historial: libro,
      esEspejo,
      hijas: [SAAB, hija(7000, 7000.3, 0), OTRAS],
      eventosHijas: [evento(MOTIVO_CAMBIO_MONTO, '2026-12-21', 5000, 7000)],
    });
    expect(r.asignado_colaboradores).toBe(16500);
    expect(r.fondo_propio).toBe(23500);
    expect(r.cambio_fondo_propio).toBe(-2000);
    expect(r.entregas_pendientes.total).toBe(444 + 6975);
    // Los $2,000 salieron de la caja y bajaron el fondo propio lo mismo:
    // la diferencia es la que ya había.
    expect(r.diferencia).toBe(sinAumento.diferencia);
    // Lo que Marie pide a la empresa: lo que falta para volver a 23,500.
    expect(r.por_solicitar).toBe(23500 - r.efectivo_libro);
  });

  it('aumento con la entrega APARTE (espejo AJUSTE −2,000): la diferencia tampoco se mueve', () => {
    const r = resumenCajaMadre({
      montoFondo: 40000,
      historial: libroMadre([mov('e-aumento', 'AJUSTE', '2026-12-22', -2000)]),
      esEspejo,
      hijas: [SAAB, hija(7000, 7000, 0), OTRAS],
      eventosHijas: [evento(MOTIVO_CAMBIO_MONTO, '2026-12-22', 5000, 7000)],
    });
    expect(r.entregas_pendientes).toEqual({ n: 2, total: 2444 });
    expect(r.efectivo_libro).toBe(round(antes.efectivo_libro - 2000));
    expect(r.efectivo_esperado).toBe(
      round((antes.efectivo_esperado ?? 0) - 2000),
    );
    expect(r.diferencia).toBe(antes.diferencia);
  });

  it('cierre CON devolución de efectivo (espejo AJUSTE +350): entra a la caja y al esperado', () => {
    const r = resumenCajaMadre({
      montoFondo: 40000,
      historial: libroMadre([mov('e-devolucion', 'AJUSTE', '2026-12-23', 350)]),
      esEspejo,
      hijas: [GREG_5K, OTRAS],
      eventosHijas: [evento(MOTIVO_CIERRE, '2026-12-23', 4000, null)],
    });
    expect(r.efectivo_libro).toBe(round(antes.efectivo_libro + 350));
    expect(r.efectivo_esperado).toBe(
      round((antes.efectivo_esperado ?? 0) + 350),
    );
    expect(r.diferencia).toBe(antes.diferencia);
  });

  it('reabrir la caja deshace el efecto del cierre', () => {
    const r = resumenCajaMadre({
      montoFondo: 40000,
      historial: libroMadre(),
      esEspejo,
      hijas: [SAAB, GREG_5K, OTRAS],
      eventosHijas: [
        evento(MOTIVO_CIERRE, '2026-12-23', 4000, null, '14:00'),
        evento(MOTIVO_REAPERTURA, '2026-12-23', null, 4000, '14:05'),
      ],
    });
    expect(r.cambio_fondo_propio).toBe(0);
    expect(r).toEqual(antes);
  });

  it('cambio del fondo TOTAL de la madre (renglón de su propio libro): mismo ancla', () => {
    // La empresa sube su fondo de 40,000 a 42,000 y le entrega los 2,000.
    const r = resumenCajaMadre({
      montoFondo: 42000,
      historial: libroMadre(
        [
          cambio('c-m', '2026-12-22', 40000, 42000, '14:00'),
          mov('a-m', 'AJUSTE', '2026-12-22', 2000, '14:01', {
            cambio_fondo_id: 'c-m',
          }),
        ],
        42000,
      ),
      esEspejo,
      hijas: [SAAB, GREG_5K, OTRAS],
    });
    expect(r.fondo_propio).toBe(27500);
    expect(r.cambio_fondo_propio).toBe(2000);
    expect(r.efectivo_libro).toBe(round(antes.efectivo_libro + 2000));
    expect(r.diferencia).toBe(antes.diferencia);
  });

  it('efectoHijaEnFondoPropio: signo de cada motivo', () => {
    expect(
      efectoHijaEnFondoPropio(evento(MOTIVO_CAMBIO_MONTO, 'd', 5000, 7000)),
    ).toBe(-2000);
    expect(
      efectoHijaEnFondoPropio(evento(MOTIVO_CAMBIO_MONTO, 'd', 7000, 5000)),
    ).toBe(2000);
    expect(
      efectoHijaEnFondoPropio(evento(MOTIVO_CAMBIO_MONTO, 'd', null, 3000)),
    ).toBe(-3000);
    expect(
      efectoHijaEnFondoPropio(evento(MOTIVO_CIERRE, 'd', 4000, null)),
    ).toBe(4000);
    expect(
      efectoHijaEnFondoPropio(evento(MOTIVO_CIERRE, 'd', null, null)),
    ).toBe(0);
    expect(
      efectoHijaEnFondoPropio(evento(MOTIVO_REAPERTURA, 'd', null, 4000)),
    ).toBe(-4000);
    expect(efectoHijaEnFondoPropio(evento('OTRO', 'd', 1, 2))).toBe(0);
  });
});

function round(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
