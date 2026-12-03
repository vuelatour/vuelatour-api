import { ConciliacionService } from './conciliacion.service';
import type { PyservicesService } from '../pyservices/pyservices.service';
import type { IaUsoService } from '../ia-uso/ia-uso.service';
import { sembrarPartes } from './conciliacion-partes.fixture-spec';
import {
  TipoMovimientoBancario,
  type MovimientoImportDto,
} from './dto/conciliacion.dto';
import {
  fakePostgrest,
  type Tablas,
} from './conciliacion-postgrest.fixture-spec';

/**
 * UNA IMPORTACIÓN A LA VEZ POR CUENTA (3-dic-2026, API 0.0.158, invariante
 * 152). Caso REAL del 25-nov-2026: un doble clic en «Importar» mandó el
 * estado de cuenta de GASTOS GNRAL dos veces con 1.4 s de diferencia; las dos
 * importaciones leyeron «no está» antes de que alguna insertara y los 24
 * movimientos nuevos entraron repetidos. Reporte de la oficina: «casi nos da
 * un infarto con 31K que estaban perdidos… el sistema está DUPLICANDO».
 */
const CTA = 'cta-gastos';
const OTRA = 'cta-combustible';
const USER = 'user-1';

const linea = (
  fecha: string,
  monto: number,
  descripcion: string,
  referencia: string,
): MovimientoImportDto => ({
  fecha,
  tipo: TipoMovimientoBancario.CARGO,
  monto,
  descripcion,
  referencia,
});

/** Los cinco cargos de AEROTRON que salieron dos veces ($31,628.83). */
const archivo = (): MovimientoImportDto[] => [
  linea(
    '2026-11-24',
    10022.78,
    'AEROTRON AEROTRON\\HANGAR NO 1 A REF. 0025830585 AUT. 218667 RFC SAC 870629UV4',
    '00000000112414320324',
  ),
  linea(
    '2026-11-24',
    6847.07,
    'AEROTRON AEROTRON\\HANGAR NO 1 A REF. 0025830585 AUT. 217881 RFC SAC 870629UV4',
    '00000000112414310257',
  ),
  linea(
    '2026-11-24',
    6625.07,
    'AEROTRON AEROTRON\\HANGAR NO 1 A REF. 9155656256 AUT. 033865 RFC SAC 870629UV4',
    '00000000112413293413',
  ),
  linea(
    '2026-11-24',
    5818,
    'AEROTRON PV AEROTRON\\\\PUERTO VALLA REF. 0025830585 AUT. 217188 RFC SAC 870629UV4',
    '00000000000418217188',
  ),
  linea(
    '2026-11-23',
    2315.91,
    'AEROTRON AEROTRON\\HANGAR NO 1 A REF. 9155656256 AUT. 557392 RFC SAC 870629UV4',
    '00000000112317041917',
  ),
];

function mundo(): Tablas {
  return {
    cuenta_bancaria: [
      { id: CTA, moneda: 'MXN', tipo: 'BANCO', alias: 'GASTOS GNRAL' },
      { id: OTRA, moneda: 'MXN', tipo: 'BANCO', alias: 'COMBUSTIBLE' },
    ],
    tarjeta_corporativa: [],
    gasto: [],
    movimiento_bancario: [],
    estado_cuenta_archivo: [],
    conciliacion_import_job: [],
  };
}

function armar(db: Tablas) {
  sembrarPartes(db);
  const fake = fakePostgrest(db);
  const svc = new ConciliacionService(
    { get: () => '' } as unknown as ConstructorParameters<
      typeof ConciliacionService
    >[0],
    fake.supabase,
    {} as PyservicesService,
    { registrar: jest.fn() } as unknown as IaUsoService,
  );
  // El cruce y los reversos no son el tema: que no estorben.
  jest
    .spyOn(
      svc as unknown as { cruzarMovimiento: () => Promise<unknown> },
      'cruzarMovimiento',
    )
    .mockResolvedValue({
      movimiento_id: 'x',
      resultado: 'SIN_CANDIDATO',
      criterio: null,
      motivo: 'sin candidatos',
      candidatos_n: 0,
    });
  jest
    .spyOn(
      svc as unknown as { aplicarReversosEnCorrida: () => Promise<number> },
      'aplicarReversosEnCorrida',
    )
    .mockResolvedValue(0);
  return { svc, db };
}

type Privado = {
  ejecutarImportEnTurno: (
    dto: unknown,
    user: string,
    onProgress: () => Promise<void>,
  ) => Promise<{ importados: number; duplicados_omitidos: number }>;
  enSeriePorCuenta: <T>(
    cuenta: string,
    alEsperar: () => Promise<void>,
    tarea: () => Promise<T>,
  ) => Promise<T>;
  importacionEnCurso: Map<string, Promise<unknown>>;
};

const dto = (cuenta = CTA) => ({
  cuenta_bancaria_id: cuenta,
  movimientos: archivo(),
});
const filasDe = (db: Tablas, cuenta = CTA) =>
  (db.movimiento_bancario ?? []).filter((m) => m.cuenta_bancaria_id === cuenta);

describe('importación del estado de cuenta: una a la vez por cuenta', () => {
  it('CONTROL · sin el candado, dos importaciones a la vez insertan las dos (así pasó el 25-nov)', async () => {
    const { svc, db } = armar(mundo());
    const p = svc as unknown as Privado;
    const sinProgreso = async () => {};
    const [a, b] = await Promise.all([
      p.ejecutarImportEnTurno(dto(), USER, sinProgreso),
      p.ejecutarImportEnTurno(dto(), USER, sinProgreso),
    ]);
    expect([a.importados, b.importados]).toEqual([5, 5]);
    expect(filasDe(db)).toHaveLength(10);
  });

  it('doble clic en «Importar»: la segunda espera a la primera y sale como 5 duplicados; quedan 5 filas, no 10', async () => {
    const { svc, db } = armar(mundo());
    const [a, b] = await Promise.all([
      svc.importar(dto(), USER),
      svc.importar(dto(), USER),
    ]);
    expect([a.importados, a.duplicados_omitidos]).toEqual([5, 0]);
    expect([b.importados, b.duplicados_omitidos]).toEqual([0, 5]);
    expect(filasDe(db)).toHaveLength(5);
    expect(
      filasDe(db)
        .map((m) => Number(m.monto))
        .sort((x, y) => x - y),
    ).toEqual([2315.91, 5818, 6625.07, 6847.07, 10022.78]);
    // El candado se suelta: no queda nada «en curso».
    expect((svc as unknown as Privado).importacionEnCurso.size).toBe(0);
  });

  it('tres a la vez (dos pestañas y un reintento): sigue siendo UNA copia', async () => {
    const { svc, db } = armar(mundo());
    const r = await Promise.all([
      svc.importar(dto(), USER),
      svc.importar(dto(), USER),
      svc.importar(dto(), USER),
    ]);
    expect(r.map((x) => x.importados)).toEqual([5, 0, 0]);
    expect(filasDe(db)).toHaveLength(5);
  });

  it('cuentas DISTINTAS no se esperan entre sí y cada una importa lo suyo', async () => {
    const { svc, db } = armar(mundo());
    const [a, b] = await Promise.all([
      svc.importar(dto(CTA), USER),
      svc.importar(dto(OTRA), USER),
    ]);
    expect([a.importados, b.importados]).toEqual([5, 5]);
    expect(filasDe(db, CTA)).toHaveLength(5);
    expect(filasDe(db, OTRA)).toHaveLength(5);
  });
});

describe('enSeriePorCuenta: orden, aviso de espera y liberación', () => {
  const armarSerie = () => armar(mundo()).svc as unknown as Privado;
  const puerta = () => {
    let abrir!: () => void;
    const p = new Promise<void>((ok) => (abrir = ok));
    return { p, abrir };
  };

  it('la segunda no empieza hasta que la primera termina, y solo ella avisa que está esperando', async () => {
    const p = armarSerie();
    const g = puerta();
    const pasos: string[] = [];
    const esperas: string[] = [];
    const uno = p.enSeriePorCuenta(
      CTA,
      () => Promise.resolve(void esperas.push('uno')),
      async () => {
        pasos.push('uno:inicio');
        await g.p;
        pasos.push('uno:fin');
        return 1;
      },
    );
    const dos = p.enSeriePorCuenta(
      CTA,
      () => Promise.resolve(void esperas.push('dos')),
      () => {
        pasos.push('dos:inicio');
        return Promise.resolve(2);
      },
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(pasos).toEqual(['uno:inicio']);
    g.abrir();
    expect(await Promise.all([uno, dos])).toEqual([1, 2]);
    expect(pasos).toEqual(['uno:inicio', 'uno:fin', 'dos:inicio']);
    expect(esperas).toEqual(['dos']);
    expect(p.importacionEnCurso.size).toBe(0);
  });

  it('si la primera truena, la segunda corre igual y el candado no se queda pegado', async () => {
    const p = armarSerie();
    const uno = p.enSeriePorCuenta(
      CTA,
      async () => {},
      () => Promise.reject(new Error('boom')),
    );
    const dos = p.enSeriePorCuenta(
      CTA,
      async () => {},
      () => Promise.resolve('ok'),
    );
    await expect(uno).rejects.toThrow('boom');
    await expect(dos).resolves.toBe('ok');
    expect(p.importacionEnCurso.size).toBe(0);
    // Y una tercera, ya sin nadie delante, no espera a nadie.
    await expect(
      p.enSeriePorCuenta(
        CTA,
        () => Promise.reject(new Error('no debía esperar')),
        () => Promise.resolve('libre'),
      ),
    ).resolves.toBe('libre');
  });

  it('un fallo al AVISAR la espera no tumba la importación', async () => {
    const p = armarSerie();
    const g = puerta();
    const uno = p.enSeriePorCuenta(
      CTA,
      async () => {},
      () => g.p,
    );
    const dos = p.enSeriePorCuenta(
      CTA,
      () => Promise.reject(new Error('no se pudo escribir el avance')),
      () => Promise.resolve('importó'),
    );
    g.abrir();
    await uno;
    await expect(dos).resolves.toBe('importó');
  });
});
