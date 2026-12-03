import { AircraftService } from './aircraft.service';

/**
 * 3-dic-2026 (API 0.0.156) · caso real del XA-VGV: «aquí aparece como no
 * apto pero más abajo en la sección del seguro se modificó desde hace un
 * mes». El documento «Seguro» de «Permisos y licencias» ya decía 24/10/2027 y
 * la póliza de la tarjeta «Seguros» seguía en 25/10/2026. La REGLA no cambia
 * (póliza vencida ⇒ No apto); la razón ahora dice dónde se corrige.
 */

type Fila = Record<string, unknown>;

function armar(seguros: Fila[], expirations: Record<string, unknown>) {
  const tablas: Record<string, Fila[]> = {
    mantenimiento: [],
    aeronave_discrepancia: [],
    motor: [],
    helice: [],
    aeronave_seguro: seguros,
  };
  const from = (tabla: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'neq', 'is', 'not', 'in', 'order']) {
      q[m] = () => q;
    }
    q.then = (ok: (v: unknown) => unknown, err?: (e: unknown) => unknown) =>
      Promise.resolve({ data: tablas[tabla] ?? [], error: null }).then(ok, err);
    return q;
  };
  const service = new AircraftService(
    { service: { from } } as never,
    {
      findBlockingExpirationsBulk: jest.fn().mockResolvedValue(new Map()),
      ...expirations,
    } as never,
    {} as never,
  );
  jest
    .spyOn(service as unknown as { hoyCancun: () => string }, 'hoyCancun')
    .mockReturnValue('2026-11-30');
  const aptitud = (ids: string[]) =>
    (
      service as unknown as {
        aptitudBulk: (
          ids: string[],
          maxTaco: Map<string, number>,
        ) => Promise<Map<string, { apto: boolean; razones: string[] }>>;
      }
    ).aptitudBulk(ids, new Map());
  return { aptitud };
}

describe('semáforo del avión · póliza de seguro vencida', () => {
  it('caso XA-VGV: sigue «No apto» y la razón dice que falta la póliza de «Seguros»', async () => {
    const vigenciaDocumentoSeguro = jest
      .fn()
      .mockResolvedValue(new Map([['vgv', '2027-10-24']]));
    const { aptitud } = armar(
      [{ aeronave_id: 'vgv', vigente_hasta: '2026-10-25' }],
      { vigenciaDocumentoSeguro },
    );
    const r = (await aptitud(['vgv', 'otro'])).get('vgv');
    expect(r?.apto).toBe(false);
    expect(r?.razones).toEqual([
      'Póliza de seguro vencida el 25/10/2026 en la tarjeta «Seguros». En «Permisos y licencias» el Seguro ya vence el 24/10/2027: falta actualizar la vigencia de la póliza en «Seguros»',
    ]);
    // UNA lectura, solo de los aviones con la póliza vencida.
    expect(vigenciaDocumentoSeguro).toHaveBeenCalledTimes(1);
    expect(vigenciaDocumentoSeguro).toHaveBeenCalledWith(['vgv']);
  });

  it('con la póliza vigente (como quedó el 1-dic) el avión es apto y NO se lee nada más', async () => {
    const vigenciaDocumentoSeguro = jest.fn();
    const { aptitud } = armar(
      [{ aeronave_id: 'vgv', vigente_hasta: '2027-10-24' }],
      { vigenciaDocumentoSeguro },
    );
    const r = (await aptitud(['vgv'])).get('vgv');
    expect(r).toMatchObject({ apto: true, razones: [] });
    expect(vigenciaDocumentoSeguro).not.toHaveBeenCalled();
  });

  it('varias pólizas: cuenta la más lejana (una vencida y una vigente ⇒ apto)', async () => {
    const { aptitud } = armar(
      [
        { aeronave_id: 'vgv', vigente_hasta: '2026-10-25' },
        { aeronave_id: 'vgv', vigente_hasta: '2027-10-24' },
      ],
      { vigenciaDocumentoSeguro: jest.fn() },
    );
    expect((await aptitud(['vgv'])).get('vgv')?.apto).toBe(true);
  });

  it('si el documento no se puede leer, el semáforo decide igual y la razón dice dónde corregir', async () => {
    const base =
      'Póliza de seguro vencida el 25/10/2026: actualiza su vigencia en la tarjeta «Seguros» del avión';
    const seguros = [{ aeronave_id: 'vgv', vigente_hasta: '2026-10-25' }];
    const falla = armar(seguros, {
      vigenciaDocumentoSeguro: jest.fn().mockRejectedValue(new Error('boom')),
    });
    expect((await falla.aptitud(['vgv'])).get('vgv')).toMatchObject({
      apto: false,
      razones: [base],
    });
    // Sin documento «Seguro» capturado: lo mismo.
    const sin = armar(seguros, {
      vigenciaDocumentoSeguro: jest.fn().mockResolvedValue(new Map()),
    });
    expect((await sin.aptitud(['vgv'])).get('vgv')?.razones).toEqual([base]);
  });
});
