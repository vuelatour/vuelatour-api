jest.mock('../realtime/notifications.service', () => ({
  NotificationsService: class {},
}));
jest.mock('../vision/vision.service', () => ({ VisionService: class {} }));

import { ExpensesService } from './expenses.service';

/**
 * 3-dic-2026 (API 0.0.157, invariante 151) · «¿Duplicado?»: con cuál gasto
 * se parece. Cableado de `anexarParecidos`: UNA lectura por página, solo si
 * hay marcados, y nunca tumba la lista.
 */

type Fila = Record<string, unknown>;

function armar(resolver: () => { data: Fila[] | null; error: unknown }) {
  const llamadas: string[][] = [];
  const from = (tabla: string) => {
    const pasos: string[] = [tabla];
    llamadas.push(pasos);
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'in', 'gte', 'lte', 'order', 'range']) {
      q[m] = (...args: unknown[]) => {
        pasos.push(`${m}(${args.map((a) => JSON.stringify(a)).join(',')})`);
        return q;
      };
    }
    q.then = (ok: (v: unknown) => unknown, err?: (e: unknown) => unknown) =>
      Promise.resolve(resolver()).then(ok, err);
    return q;
  };
  const svc = new ExpensesService(
    { service: { from } } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const anexar = (rows: Fila[]) =>
    (
      svc as unknown as { anexarParecidos: (r: Fila[]) => Promise<void> }
    ).anexarParecidos(rows);
  return { anexar, llamadas };
}

const gasto = (id: string, extra: Fila = {}): Fila => ({
  id,
  monto: '100.00',
  moneda: 'MXN',
  fecha_gasto: '2026-11-25',
  proveedor_id: null,
  categoria: 'GAS',
  duplicado_sospechado: false,
  created_at: '2026-11-26T16:34:00+00:00',
  ...extra,
});

describe('GET /expenses → parecidos de cada «¿Duplicado?»', () => {
  it('el marcado gana `parecidos` y `parecidos_total`; los demás quedan byte a byte', async () => {
    const pareja = gasto('pareja', {
      notas: 'propina efectivo combustible',
      captura: { nombre: 'Gregorio Jurado' },
      aeronave: { matricula: 'XB-PEV' },
      vuelo: { folio: 489 },
      vuelo_id: 'v-489',
    });
    const { anexar, llamadas } = armar(() => ({
      data: [
        pareja,
        gasto('marcado'),
        gasto('otra-categoria', { categoria: 'TAXI' }),
      ],
      error: null,
    }));
    const marcado = gasto('marcado', { duplicado_sospechado: true });
    const normal = gasto('normal');
    const antes = JSON.stringify(normal);
    await anexar([marcado, normal]);

    expect(marcado.parecidos_total).toBe(1);
    expect(marcado.parecidos).toMatchObject([
      {
        id: 'pareja',
        monto: 100,
        nota: 'propina efectivo combustible',
        capturado_por: 'Gregorio Jurado',
        matricula: 'XB-PEV',
        vuelo_folio: 489,
        motivo: 'MISMA_CATEGORIA',
        dias: 0,
      },
    ]);
    expect(JSON.stringify(normal)).toBe(antes);

    // UNA lectura: los montos de los marcados y ±7 días de sus fechas.
    expect(llamadas).toHaveLength(1);
    expect(llamadas[0][0]).toBe('gasto');
    expect(llamadas[0]).toEqual(
      expect.arrayContaining([
        'in("monto",[100])',
        'gte("fecha_gasto","2026-11-18")',
        'lte("fecha_gasto","2026-12-02")',
        'range(0,999)',
      ]),
    );
  });

  it('sin marcados en la página NO se lee nada', async () => {
    const { anexar, llamadas } = armar(() => ({ data: [], error: null }));
    const rows = [gasto('a'), gasto('b')];
    await anexar(rows);
    expect(llamadas).toHaveLength(0);
    expect(rows[0]).not.toHaveProperty('parecidos');
  });

  it('sin pareja (se borró o se corrigió): `parecidos: []`, que el panel sí puede decir', async () => {
    const { anexar } = armar(() => ({
      data: [gasto('marcado')],
      error: null,
    }));
    const marcado = gasto('marcado', { duplicado_sospechado: true });
    await anexar([marcado]);
    expect(marcado.parecidos).toEqual([]);
    expect(marcado.parecidos_total).toBe(0);
  });

  it('si la lectura falla la fila sale SIN las llaves (no se afirma nada) y la lista no se cae', async () => {
    const { anexar } = armar(() => ({
      data: null,
      error: { message: 'boom' },
    }));
    const marcado = gasto('marcado', { duplicado_sospechado: true });
    await expect(anexar([marcado])).resolves.toBeUndefined();
    expect(marcado).not.toHaveProperty('parecidos');
    expect(marcado).not.toHaveProperty('parecidos_total');
  });
});
