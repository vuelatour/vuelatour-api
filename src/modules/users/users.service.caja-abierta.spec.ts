import { Logger } from '@nestjs/common';
import { UsersService } from './users.service';
import type { EmailService } from '../notifications/email.service';
import type { PushService } from '../realtime/push.service';
import type { SupabaseService } from '../supabase/supabase.service';

/**
 * BAJA DE UN USUARIO CON CAJA CHICA ABIERTA (23-dic-2026, invariante 155).
 * Marie: «ya se dio de baja un piloto, pero este piloto gastó todo su fondo
 * en efectivo, entonces esos gastos están ahí volando». La baja NO cierra la
 * caja (cerrarla pide decidir qué pasó con el efectivo): la respuesta avisa
 * con `caja_abierta` para que el panel mande a cerrarla.
 */
type Res = { data: unknown; error: null | { message: string } };

function armar(tablas: Record<string, Res>) {
  const consultas: Array<{ tabla: string; filtros: Record<string, unknown> }> =
    [];
  const from = (tabla: string) => {
    const consulta = { tabla, filtros: {} as Record<string, unknown> };
    consultas.push(consulta);
    const res = tablas[tabla] ?? { data: null, error: null };
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'update', 'neq', 'in', 'is', 'limit']) {
      q[m] = () => q;
    }
    q.eq = (col: string, val: unknown) => {
      consulta.filtros[col] = val;
      return q;
    };
    q.maybeSingle = () => Promise.resolve(res);
    q.then = (resolve: (v: Res) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(res).then(resolve, reject);
    return q;
  };
  const service = new UsersService(
    { service: { from } } as unknown as SupabaseService,
    {} as unknown as EmailService,
    {} as unknown as PushService,
  );
  return { service, consultas };
}

const SAAB = {
  id: 'u-saab',
  supabase_auth_id: 'auth-1',
  nombre: 'Alexander E. Saab',
  email: 'saab@vuelatour.com',
  rol: 'PILOTO',
  estado: 'INACTIVO',
  tiene_fondo_caja: true,
};

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('UsersService — baja con caja chica abierta', () => {
  it('dar de baja a quien tiene la caja ABIERTA devuelve `caja_abierta` con su fondo', async () => {
    const { service, consultas } = armar({
      usuario: { data: SAAB, error: null },
      caja_chica_fondo: { data: { id: 'f-saab' }, error: null },
    });

    const r = await service.softDelete('u-saab', 'admin-1');

    expect(r.estado).toBe('INACTIVO');
    expect(r.caja_abierta).toEqual({ fondo_id: 'f-saab' });
    // Solo la caja ABIERTA de ESE usuario.
    expect(
      consultas.find((c) => c.tabla === 'caja_chica_fondo')!.filtros,
    ).toEqual({ usuario_id: 'u-saab', activo: true });
  });

  it('sin caja abierta la respuesta es la de siempre (sin la llave)', async () => {
    const { service } = armar({
      usuario: { data: SAAB, error: null },
      caja_chica_fondo: { data: null, error: null },
    });

    const r = await service.softDelete('u-saab', 'admin-1');

    expect(Object.keys(r)).not.toContain('caja_abierta');
  });

  it('si la caja no se puede revisar, la baja NO falla: solo no avisa', async () => {
    const { service } = armar({
      usuario: { data: SAAB, error: null },
      caja_chica_fondo: { data: null, error: { message: 'caída' } },
    });

    const r = await service.softDelete('u-saab', 'admin-1');

    expect(r.estado).toBe('INACTIVO');
    expect(Object.keys(r)).not.toContain('caja_abierta');
  });

  it('una edición que NO es baja ni siquiera mira la caja', async () => {
    const { service, consultas } = armar({
      usuario: { data: { ...SAAB, estado: 'ACTIVO' }, error: null },
      caja_chica_fondo: { data: { id: 'f-saab' }, error: null },
    });

    const r = await service.update('u-saab', { telefono: '998' }, 'admin-1');

    expect(Object.keys(r)).not.toContain('caja_abierta');
    expect(consultas.some((c) => c.tabla === 'caja_chica_fondo')).toBe(false);
  });
});
